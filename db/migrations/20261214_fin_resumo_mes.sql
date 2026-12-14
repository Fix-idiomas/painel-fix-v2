-- 20261214_fin_resumo_mes.sql
--
-- Etapa 3, passo 1 da "API" de dados: a regra do resumo financeiro do mês passa
-- a viver no banco, num lugar só, para o app e o MCP usarem a mesma conta.
--
-- Critério oficial (decidido em 2026-12-14):
--   • Visão principal por VENCIMENTO, mês fechado (dia 01 ao último dia);
--     cancelados não entram; "realizado" = status 'paid';
--     "atrasado" = não pago com vencimento antes de hoje (fuso de São Paulo).
--   • Linha de CAIXA: o que foi pago dentro do mês (data do pagamento, fuso SP).
--   • Outras receitas SEMPRE entram nas entradas.
--   • Repasse a professores = ESTIMATIVA (aulas × valor da hora), à parte:
--     entra no saldo previsto, não no realizado. Usa o período de pagamento dos
--     professores que TERMINA no mês (corte configurável; padrão dia 01 = mês
--     fechado; ex.: corte 10 → de 10/11 a 09/12 = "dezembro").
--
-- Objetos:
--   tenant_settings.teacher_pay_cutoff_day  (1..28, padrão 1)
--   fin_valor_hora(...)                     valor da hora por tamanho de turma
--   fin_periodo_professores(ano, mes)       período de pagamento que termina no mês
--   fin_repasse_professores(de, ate)        repasse estimado por professor
--   fin_resumo_mes(ano, mes, pendentes)     o resumo (jsonb)
--
-- Todas SECURITY INVOKER: rodam com as permissões de quem chama (RLS vale).
-- Só `authenticated` executa. Leitura pura: funcionam via GET (transação READ
-- ONLY), inclusive para o token do MCP.
--
-- Idempotente.

begin;

-- Configuração: dia de início do período de pagamento dos professores ----------
alter table public.tenant_settings
  add column if not exists teacher_pay_cutoff_day smallint not null default 1;

do $do$
begin
  if not exists (
    select 1 from pg_constraint
     where conname = 'tenant_settings_teacher_pay_cutoff_day_chk'
       and conrelid = 'public.tenant_settings'::regclass
  ) then
    alter table public.tenant_settings
      add constraint tenant_settings_teacher_pay_cutoff_day_chk
      check (teacher_pay_cutoff_day between 1 and 28);
  end if;
end
$do$;

comment on column public.tenant_settings.teacher_pay_cutoff_day is
  'Dia de início do período de pagamento dos professores. 1 = mês fechado; 10 = de 10 a 09 do mês seguinte.';

-- Valor da hora (mesma regra de teacherGateway.sumTeacherPayoutByMonth) --------
-- flat: hourly_rate. by_size: primeira regra (na ordem) com min <= n <= max,
-- n = headcount (ou 1); sem casamento, a regra de menor min; valor 0/ausente
-- cai no hourly_rate.
create or replace function public.fin_valor_hora(
  p_rate_mode text, p_hourly numeric, p_rules jsonb, p_headcount integer)
returns numeric
language sql
immutable
set search_path = public
as $fn$
  with n as (
    select case when coalesce(p_headcount, 0) > 0 then p_headcount else 1 end as v
  ),
  regras as (
    select r, i
      from jsonb_array_elements(
             case when jsonb_typeof(p_rules) = 'array' then p_rules else '[]'::jsonb end
           ) with ordinality as e(r, i)
  ),
  escolhida as (
    select coalesce(
      (select r from regras, n
        where (r->>'min' is null or n.v >= (r->>'min')::numeric)
          and (r->>'max' is null or n.v <= (r->>'max')::numeric)
        order by i limit 1),
      (select r from regras order by coalesce((r->>'min')::numeric, 0), i limit 1)
    ) as r
  )
  select case
    when coalesce(p_rate_mode, 'flat') <> 'by_size'
      or (select count(*) from regras) = 0
      then coalesce(p_hourly, 0)
    else coalesce(nullif((select (r->>'hourly_rate')::numeric from escolhida), 0), p_hourly, 0)
  end;
$fn$;

-- Período de pagamento dos professores que termina no mês ----------------------
create or replace function public.fin_periodo_professores(p_ano integer, p_mes integer)
returns table (de date, ate date)
language sql
stable
set search_path = public
as $fn$
  with c as (
    select coalesce(
      (select ts.teacher_pay_cutoff_day from public.tenant_settings ts
        where ts.tenant_id = public.current_tenant_id()),
      1) as d,
      make_date(p_ano, p_mes, 1) as ini
  )
  select
    case when d = 1 then ini else (ini - interval '1 month')::date + (d - 1) end,
    case when d = 1 then (ini + interval '1 month' - interval '1 day')::date else ini + (d - 2) end
  from c;
$fn$;

-- Repasse estimado por professor num período (datas inclusivas, fuso SP) -------
create or replace function public.fin_repasse_professores(p_de date, p_ate date)
returns table (teacher_id uuid, professor text, aulas integer, horas numeric, valor numeric)
language sql
stable
set search_path = public
as $fn$
  select t.id,
         t.name,
         count(*)::integer,
         sum(s.duration_hours),
         round(sum(s.duration_hours *
               public.fin_valor_hora(t.rate_mode, t.hourly_rate, t.rate_rules, s.headcount_snapshot)), 2)
    from public.sessions s
    join public.turmas tu on tu.id = s.turma_id
    join public.teachers t on t.id = s.teacher_id_snapshot
   where (s.date at time zone 'America/Sao_Paulo')::date between p_de and p_ate
     and s.duration_hours > 0
   group by t.id, t.name
   order by t.name;
$fn$;

-- Resumo do mês ------------------------------------------------------------------
create or replace function public.fin_resumo_mes(
  p_ano integer, p_mes integer, p_pendentes boolean default false)
returns jsonb
language plpgsql
stable
set search_path = public
as $fn$
declare
  c_limite constant integer := 300;
  v_ini   date;
  v_fim   date;   -- exclusivo
  v_hoje  date := (now() at time zone 'America/Sao_Paulo')::date;
  v_rot   text;
  v_mens  jsonb;
  v_out   jsonb;
  v_gas   jsonb;
  v_ent   jsonb;
  v_cx_mens numeric;
  v_cx_out  numeric;
  v_cx_gas  numeric;
  v_per   record;
  v_rep   jsonb;
  v_rep_total numeric;
  v_avisos jsonb := '[]'::jsonb;
  v_n_ent integer;
  v_n_tpl integer;
  v_pend  jsonb := null;
  v_q_pag integer; v_q_mens integer; v_q_out integer;
begin
  if p_ano is null or p_mes is null or p_ano not between 2020 and 2100 or p_mes not between 1 and 12 then
    raise exception 'Parâmetros inválidos (ano 2020–2100, mês 1–12).' using errcode = '22023';
  end if;

  v_ini := make_date(p_ano, p_mes, 1);
  v_fim := (v_ini + interval '1 month')::date;
  v_rot := lpad(p_mes::text, 2, '0') || '/' || p_ano;

  -- Agregados por vencimento -------------------------------------------------
  select jsonb_build_object(
           'quantidade', count(*),
           'previsto',  coalesce(sum(amount), 0),
           'realizado', coalesce(sum(amount) filter (where status = 'paid'), 0),
           'pendente',  coalesce(sum(amount) filter (where status <> 'paid'), 0),
           'atrasado',  coalesce(sum(amount) filter (where status <> 'paid' and due_date < v_hoje), 0))
    into v_mens
    from public.payments
   where due_date >= v_ini and due_date < v_fim and status <> 'canceled';

  select jsonb_build_object(
           'quantidade', count(*),
           'previsto',  coalesce(sum(amount), 0),
           'realizado', coalesce(sum(amount) filter (where status = 'paid'), 0),
           'pendente',  coalesce(sum(amount) filter (where status <> 'paid'), 0),
           'atrasado',  coalesce(sum(amount) filter (where status <> 'paid' and due_date < v_hoje), 0))
    into v_out
    from public.other_revenues
   where due_date >= v_ini and due_date < v_fim and status <> 'canceled';

  select jsonb_build_object(
           'quantidade', count(*),
           'previsto',  coalesce(sum(amount), 0),
           'realizado', coalesce(sum(amount) filter (where status = 'paid'), 0),
           'pendente',  coalesce(sum(amount) filter (where status <> 'paid'), 0),
           'atrasado',  coalesce(sum(amount) filter (where status <> 'paid' and due_date < v_hoje), 0))
    into v_gas
    from public.expense_entries
   where due_date >= v_ini and due_date < v_fim and status <> 'canceled';

  v_ent := jsonb_build_object(
    'quantidade', (v_mens->>'quantidade')::int + (v_out->>'quantidade')::int,
    'previsto',  (v_mens->>'previsto')::numeric  + (v_out->>'previsto')::numeric,
    'realizado', (v_mens->>'realizado')::numeric + (v_out->>'realizado')::numeric,
    'pendente',  (v_mens->>'pendente')::numeric  + (v_out->>'pendente')::numeric,
    'atrasado',  (v_mens->>'atrasado')::numeric  + (v_out->>'atrasado')::numeric);

  -- Caixa: pago dentro do mês (data do pagamento, fuso SP) --------------------
  select coalesce(sum(amount), 0) into v_cx_mens from public.payments
   where status = 'paid' and (paid_at at time zone 'America/Sao_Paulo')::date >= v_ini
     and (paid_at at time zone 'America/Sao_Paulo')::date < v_fim;
  select coalesce(sum(amount), 0) into v_cx_out from public.other_revenues
   where status = 'paid' and (paid_at at time zone 'America/Sao_Paulo')::date >= v_ini
     and (paid_at at time zone 'America/Sao_Paulo')::date < v_fim;
  select coalesce(sum(amount), 0) into v_cx_gas from public.expense_entries
   where status = 'paid' and (paid_at at time zone 'America/Sao_Paulo')::date >= v_ini
     and (paid_at at time zone 'America/Sao_Paulo')::date < v_fim;

  -- Repasse estimado a professores (período que termina no mês) ---------------
  select * into v_per from public.fin_periodo_professores(p_ano, p_mes);
  select coalesce(sum(r.valor), 0),
         coalesce(jsonb_agg(jsonb_build_object(
           'professor', r.professor, 'aulas', r.aulas, 'horas', r.horas, 'valor', r.valor)
           order by r.professor), '[]'::jsonb)
    into v_rep_total, v_rep
    from public.fin_repasse_professores(v_per.de, v_per.ate) r;

  -- Avisos -------------------------------------------------------------------
  select count(*) into v_n_ent from public.expense_entries where competence_month = v_ini;
  if v_n_ent = 0 then
    select count(*) into v_n_tpl from public.expense_templates where active;
    if v_n_tpl > 0 then
      v_avisos := v_avisos || to_jsonb(
        'Os gastos recorrentes de ' || v_rot || ' ainda não foram gerados (' || v_n_tpl ||
        ' modelo(s) ativo(s)). As contas a pagar deste mês podem estar incompletas — gere em Financeiro → Gastos.');
    end if;
  end if;

  -- Pendentes (opcional; listas limitadas, totais consideram tudo) ------------
  if p_pendentes then
    select count(*) into v_q_pag from public.expense_entries
     where due_date >= v_ini and due_date < v_fim and status = 'pending';
    select count(*) into v_q_mens from public.payments
     where due_date >= v_ini and due_date < v_fim and status = 'pending';
    select count(*) into v_q_out from public.other_revenues
     where due_date >= v_ini and due_date < v_fim and status = 'pending';

    v_pend := jsonb_build_object(
      'a_pagar', coalesce((
        select jsonb_agg(jsonb_build_object(
                 'descricao', coalesce(x.title_snapshot, '(sem título)'),
                 'categoria', x.category,
                 'vencimento', x.due_date,
                 'valor', x.amount,
                 'status', case when x.due_date < v_hoje then 'atrasado' else 'pendente' end)
                 order by x.due_date, x.id)
          from (select * from public.expense_entries
                 where due_date >= v_ini and due_date < v_fim and status = 'pending'
                 order by due_date, id limit c_limite) x), '[]'::jsonb),
      'a_receber_mensalidades', coalesce((
        select jsonb_agg(jsonb_build_object(
                 'aluno', coalesce(x.student_name_snapshot, '(sem nome)'),
                 'vencimento', x.due_date,
                 'valor', x.amount,
                 'status', case when x.due_date < v_hoje then 'atrasado' else 'pendente' end)
                 order by x.due_date, x.id)
          from (select * from public.payments
                 where due_date >= v_ini and due_date < v_fim and status = 'pending'
                 order by due_date, id limit c_limite) x), '[]'::jsonb),
      'a_receber_outras', coalesce((
        select jsonb_agg(jsonb_build_object(
                 'descricao', coalesce(x.title, '(sem título)'),
                 'vencimento', x.due_date,
                 'valor', x.amount,
                 'status', case when x.due_date < v_hoje then 'atrasado' else 'pendente' end)
                 order by x.due_date, x.id)
          from (select * from public.other_revenues
                 where due_date >= v_ini and due_date < v_fim and status = 'pending'
                 order by due_date, id limit c_limite) x), '[]'::jsonb));

    if v_q_pag > c_limite then
      v_avisos := v_avisos || to_jsonb(format('Lista de contas a pagar pendentes limitada a %s itens (há %s). Os totais consideram todos.', c_limite, v_q_pag));
    end if;
    if v_q_mens > c_limite then
      v_avisos := v_avisos || to_jsonb(format('Lista de mensalidades pendentes limitada a %s itens (há %s). Os totais consideram todos.', c_limite, v_q_mens));
    end if;
    if v_q_out > c_limite then
      v_avisos := v_avisos || to_jsonb(format('Lista de outras receitas pendentes limitada a %s itens (há %s). Os totais consideram todos.', c_limite, v_q_out));
    end if;
  end if;

  return jsonb_build_object(
    'mes', p_mes,
    'ano', p_ano,
    'hoje', v_hoje,
    'criterio', 'vencimento dentro do mês (01 ao último dia); cancelados não entram; caixa = pago dentro do mês',
    'entradas', jsonb_build_object('mensalidades', v_mens, 'outras_receitas', v_out, 'total', v_ent),
    'saidas', jsonb_build_object('gastos', v_gas),
    'repasse_professores', jsonb_build_object(
      'tipo', 'estimativa (aulas registradas × valor da hora)',
      'periodo', jsonb_build_object('de', v_per.de, 'ate', v_per.ate),
      'estimado', v_rep_total,
      'professores', v_rep),
    'saldo', jsonb_build_object(
      'realizado', (v_ent->>'realizado')::numeric - (v_gas->>'realizado')::numeric,
      'previsto',  (v_ent->>'previsto')::numeric  - (v_gas->>'previsto')::numeric - v_rep_total),
    'caixa', jsonb_build_object(
      'entrou', v_cx_mens + v_cx_out,
      'entrou_mensalidades', v_cx_mens,
      'entrou_outras_receitas', v_cx_out,
      'saiu', v_cx_gas,
      'saldo', v_cx_mens + v_cx_out - v_cx_gas),
    'pendentes', v_pend,
    'avisos', v_avisos);
end;
$fn$;

-- Permissões: só usuários logados -------------------------------------------------
revoke all on function public.fin_valor_hora(text, numeric, jsonb, integer) from public, anon;
revoke all on function public.fin_periodo_professores(integer, integer) from public, anon;
revoke all on function public.fin_repasse_professores(date, date) from public, anon;
revoke all on function public.fin_resumo_mes(integer, integer, boolean) from public, anon;
grant execute on function public.fin_valor_hora(text, numeric, jsonb, integer) to authenticated;
grant execute on function public.fin_periodo_professores(integer, integer) to authenticated;
grant execute on function public.fin_repasse_professores(date, date) to authenticated;
grant execute on function public.fin_resumo_mes(integer, integer, boolean) to authenticated;

commit;

notify pgrst, 'reload schema';
