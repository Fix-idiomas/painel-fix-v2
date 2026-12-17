-- 2026-12-17 — MCP: primeira ferramenta de ESCRITA — dar baixa em mensalidades
--
-- Fluxo em duas etapas (a IA nunca grava sem o usuário ver o resumo):
--   1. mcp_baixa_mensalidades_preparar(ids, pago_em) → NÃO mexe nas mensalidades;
--      devolve o resumo + um CÓDIGO de confirmação (uso único, 10 minutos, preso
--      ao usuário, às mensalidades e à data).
--   2. mcp_baixa_mensalidades_confirmar(codigo) → executa exatamente o que foi
--      resumido; mensalidade que deixou de estar pendente no meio-tempo é ignorada.
--
-- Segurança:
--   • SECURITY INVOKER: o RLS de payments decide (finance write + tenant_can_write);
--     além disso as funções checam a permissão de forma explícita, com mensagem clara.
--   • Só mensalidades PENDENTES; no máximo 50 por vez; data do pagamento entre
--     1 ano atrás e hoje (fuso SP).
--   • Cada baixa gera linha em mcp_audit_log (antes/depois), tabela só de inserção.
--   • O hook mcp_somente_leitura ganha uma LISTA DE ESCRITA (POST) com só estas 2
--     funções; o resto continua bloqueado para tokens OAuth.
--   • Mensagens para o usuário: errcode P0001 e texto começando com "MCP: ".
--   • mcp_mensalidades_do_mes e mcp_contas_do_dia passam a devolver o id da
--     mensalidade (sem dado pessoal) para a IA conseguir apontar qual dar baixa.
--
-- ROLLBACK: reaplicar mcp_somente_leitura() de 20261217_mcp_lista_fechada.sql
-- (sem lista de escrita) + notify pgrst; depois, se quiser, drop das 2 funções e
-- das tabelas mcp_confirmacoes / mcp_audit_log.

begin;

-- ---------------------------------------------------------------------------
-- 1) Tabelas de apoio
-- ---------------------------------------------------------------------------

create table if not exists public.mcp_confirmacoes (
  id         uuid primary key default gen_random_uuid(),   -- é o "código"
  tenant_id  uuid not null default public.current_tenant_id(),
  user_id    uuid not null default auth.uid(),
  acao       text not null,
  payload    jsonb not null,
  expira_em  timestamptz not null,
  usado_em   timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists mcp_confirmacoes_user_idx on public.mcp_confirmacoes (user_id, created_at desc);

alter table public.mcp_confirmacoes enable row level security;
revoke all on public.mcp_confirmacoes from public, anon, authenticated;
grant select, insert, update on public.mcp_confirmacoes to authenticated;

drop policy if exists mcp_confirmacoes_own on public.mcp_confirmacoes;
create policy mcp_confirmacoes_own on public.mcp_confirmacoes
  for all to authenticated
  using (user_id = auth.uid() and tenant_id = public.current_tenant_id())
  with check (user_id = auth.uid() and tenant_id = public.current_tenant_id());

create table if not exists public.mcp_audit_log (
  id          bigint generated always as identity primary key,
  tenant_id   uuid not null default public.current_tenant_id(),
  user_id     uuid not null default auth.uid(),
  client_id   text,
  acao        text not null,
  tabela      text not null,
  registro_id uuid not null,
  antes       jsonb,
  depois      jsonb,
  created_at  timestamptz not null default now()
);
create index if not exists mcp_audit_log_tenant_idx on public.mcp_audit_log (tenant_id, created_at desc);

alter table public.mcp_audit_log enable row level security;
revoke all on public.mcp_audit_log from public, anon, authenticated;
grant select, insert on public.mcp_audit_log to authenticated;   -- sem update/delete: só inserção

drop policy if exists mcp_audit_log_insert on public.mcp_audit_log;
create policy mcp_audit_log_insert on public.mcp_audit_log
  for insert to authenticated
  with check (user_id = auth.uid() and tenant_id = public.current_tenant_id());

drop policy if exists mcp_audit_log_select on public.mcp_audit_log;
create policy mcp_audit_log_select on public.mcp_audit_log
  for select to authenticated
  using (tenant_id = public.current_tenant_id()
         and (user_id = auth.uid() or public.is_admin_or_finance_read(tenant_id)));

-- ---------------------------------------------------------------------------
-- 2) Leituras passam a devolver o id da mensalidade
-- ---------------------------------------------------------------------------

create or replace function public.mcp_mensalidades_do_mes(p_ano integer, p_mes integer)
returns jsonb
language plpgsql
stable
security invoker
set search_path = public
as $fn$
begin
  if p_ano is null or p_ano not between 2020 and 2100 or p_mes is null or p_mes not between 1 and 12 then
    raise exception 'Mês/ano inválido.' using errcode = '22023';
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'id', p.id,
             'student_name_snapshot', p.student_name_snapshot,
             'payer_name_snapshot', p.payer_name_snapshot, 'amount', p.amount,
             'status', p.status, 'due_date', p.due_date, 'paid_at', p.paid_at)
           order by p.student_name_snapshot)
    from payments p
    where p.competence_month = make_date(p_ano, p_mes, 1)
      and p.status <> 'canceled'), '[]'::jsonb);
end;
$fn$;

create or replace function public.mcp_contas_do_dia(p_data date)
returns jsonb
language sql
stable
security invoker
set search_path = public
as $fn$
  select jsonb_build_object(
    'gastos', coalesce((
      select jsonb_agg(jsonb_build_object(
               'title_snapshot', e.title_snapshot, 'category', e.category,
               'cost_center', e.cost_center, 'amount', e.amount, 'status', e.status,
               'due_date', e.due_date, 'paid_at', e.paid_at)
             order by e.title_snapshot)
      from expense_entries e
      where e.due_date = p_data and e.status <> 'canceled'), '[]'::jsonb),
    'mensalidades', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', p.id,
               'student_name_snapshot', p.student_name_snapshot,
               'payer_name_snapshot', p.payer_name_snapshot, 'amount', p.amount,
               'status', p.status, 'due_date', p.due_date, 'paid_at', p.paid_at)
             order by p.student_name_snapshot)
      from payments p
      where p.due_date = p_data and p.status <> 'canceled'), '[]'::jsonb),
    'outras_receitas', coalesce((
      select jsonb_agg(jsonb_build_object(
               'title', r.title, 'category', r.category, 'amount', r.amount,
               'status', r.status, 'due_date', r.due_date, 'paid_at', r.paid_at)
             order by r.title)
      from other_revenues r
      where r.due_date = p_data and r.status <> 'canceled'), '[]'::jsonb),
    'gastos_no_mes', (select count(*) from expense_entries e
                      where e.competence_month = date_trunc('month', p_data)::date),
    'modelos_ativos', (select count(*) from expense_templates t where t.active)
  );
$fn$;

-- ---------------------------------------------------------------------------
-- 3) Escrita: preparar e confirmar
-- ---------------------------------------------------------------------------

create or replace function public.mcp_baixa_mensalidades_preparar(p_ids uuid[], p_pago_em date default null)
returns jsonb
language plpgsql
volatile
security invoker
set search_path = public
as $fn$
declare
  v_tenant uuid := current_tenant_id();
  v_hoje   date := (now() at time zone 'America/Sao_Paulo')::date;
  v_data   date := coalesce(p_pago_em, (now() at time zone 'America/Sao_Paulo')::date);
  v_ids    uuid[];
  v_pend   jsonb;
  v_ign    jsonb;
  v_pend_ids uuid[];
  v_total  numeric;
  v_achadas int;
  v_codigo uuid;
  v_expira timestamptz := now() + interval '10 minutes';
begin
  if v_tenant is null or not is_admin_or_finance_write(v_tenant) then
    raise exception 'MCP: você não tem permissão para dar baixa em mensalidades.';
  end if;
  if not tenant_can_write() then
    raise exception 'MCP: a assinatura da escola não permite alterações no momento.';
  end if;

  select array_agg(distinct x) into v_ids from unnest(p_ids) x where x is not null;
  if v_ids is null or cardinality(v_ids) = 0 then
    raise exception 'MCP: informe ao menos uma mensalidade.';
  end if;
  if cardinality(v_ids) > 50 then
    raise exception 'MCP: no máximo 50 mensalidades por vez.';
  end if;
  if v_data > v_hoje then
    raise exception 'MCP: a data do pagamento não pode ser futura.';
  end if;
  if v_data < v_hoje - 366 then
    raise exception 'MCP: a data do pagamento não pode ser de mais de 1 ano atrás.';
  end if;

  select
    coalesce(jsonb_agg(jsonb_build_object(
      'id', p.id, 'aluno', p.student_name_snapshot, 'pagador', p.payer_name_snapshot,
      'competencia', to_char(p.competence_month, 'MM/YYYY'), 'vencimento', p.due_date,
      'valor', p.amount) order by p.student_name_snapshot) filter (where p.status = 'pending'), '[]'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'id', p.id, 'aluno', p.student_name_snapshot,
      'motivo', case p.status when 'paid' then 'já está paga' when 'canceled' then 'está cancelada'
                              else 'status ' || p.status end)
      order by p.student_name_snapshot) filter (where p.status <> 'pending'), '[]'::jsonb),
    array_agg(p.id) filter (where p.status = 'pending'),
    coalesce(sum(p.amount) filter (where p.status = 'pending'), 0),
    count(*)
  into v_pend, v_ign, v_pend_ids, v_total, v_achadas
  from payments p
  where p.id = any (v_ids);

  if v_pend_ids is not null then
    insert into mcp_confirmacoes (acao, payload, expira_em)
    values ('baixa_mensalidades',
            jsonb_build_object('ids', to_jsonb(v_pend_ids), 'pago_em', v_data),
            v_expira)
    returning id into v_codigo;
  end if;

  return jsonb_build_object(
    'codigo_confirmacao', v_codigo,
    'expira_em', v_expira,
    'pago_em', v_data,
    'quantidade', coalesce(cardinality(v_pend_ids), 0),
    'total', v_total,
    'mensalidades', v_pend,
    'ignoradas', v_ign,
    'nao_encontradas', cardinality(v_ids) - v_achadas
  );
end;
$fn$;

create or replace function public.mcp_baixa_mensalidades_confirmar(p_codigo uuid)
returns jsonb
language plpgsql
volatile
security invoker
set search_path = public
as $fn$
declare
  v_tenant uuid := current_tenant_id();
  v_client text := nullif(auth.jwt() ->> 'client_id', '');
  v_conf   mcp_confirmacoes%rowtype;
  v_data   date;
  v_paid_at timestamptz;
  v_id     uuid;
  v_antes  payments%rowtype;
  v_feitas jsonb := '[]'::jsonb;
  v_ign    jsonb := '[]'::jsonb;
  v_total  numeric := 0;
begin
  if v_tenant is null or not is_admin_or_finance_write(v_tenant) then
    raise exception 'MCP: você não tem permissão para dar baixa em mensalidades.';
  end if;
  if not tenant_can_write() then
    raise exception 'MCP: a assinatura da escola não permite alterações no momento.';
  end if;

  select * into v_conf from mcp_confirmacoes
   where id = p_codigo and acao = 'baixa_mensalidades'
   for update;
  if not found then
    raise exception 'MCP: código de confirmação inválido.';
  end if;
  if v_conf.usado_em is not null then
    raise exception 'MCP: este código já foi usado; nada foi alterado de novo.';
  end if;
  if v_conf.expira_em < now() then
    raise exception 'MCP: o código de confirmação expirou; prepare a baixa de novo.';
  end if;

  update mcp_confirmacoes set usado_em = now() where id = v_conf.id;

  v_data := (v_conf.payload ->> 'pago_em')::date;
  v_paid_at := case
    when v_data = (now() at time zone 'America/Sao_Paulo')::date then now()
    else (v_data + time '12:00') at time zone 'America/Sao_Paulo'
  end;

  for v_id in select (jsonb_array_elements_text(v_conf.payload -> 'ids'))::uuid loop
    select * into v_antes from payments where id = v_id for update;
    if not found or v_antes.status <> 'pending' then
      v_ign := v_ign || jsonb_build_object('id', v_id, 'aluno', v_antes.student_name_snapshot,
                                           'motivo', 'deixou de estar pendente');
      continue;
    end if;

    update payments
       set status = 'paid', paid_at = v_paid_at, canceled_at = null, cancel_note = null
     where id = v_id;

    insert into mcp_audit_log (client_id, acao, tabela, registro_id, antes, depois)
    values (v_client, 'baixa_mensalidade', 'payments', v_id,
            jsonb_build_object('status', v_antes.status, 'paid_at', v_antes.paid_at, 'amount', v_antes.amount),
            jsonb_build_object('status', 'paid', 'paid_at', v_paid_at, 'amount', v_antes.amount));

    v_feitas := v_feitas || jsonb_build_object('id', v_id, 'aluno', v_antes.student_name_snapshot,
                                               'valor', v_antes.amount);
    v_total := v_total + v_antes.amount;
  end loop;

  return jsonb_build_object(
    'baixadas', jsonb_array_length(v_feitas),
    'total', v_total,
    'pago_em', v_data,
    'mensalidades', v_feitas,
    'ignoradas', v_ign
  );
end;
$fn$;

revoke all on function public.mcp_baixa_mensalidades_preparar(uuid[], date) from public, anon;
revoke all on function public.mcp_baixa_mensalidades_confirmar(uuid) from public, anon;
grant execute on function public.mcp_baixa_mensalidades_preparar(uuid[], date) to authenticated;
grant execute on function public.mcp_baixa_mensalidades_confirmar(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- 4) Hook: lista de escrita
-- ---------------------------------------------------------------------------

create or replace function public.mcp_somente_leitura()
returns void
language plpgsql
stable
set search_path = ''
as $fn$
declare
  -- Funções que o MCP pode LER (GET /rpc/<nome>). Acrescentar aqui, uma a uma.
  c_leitura constant text[] := array[
    'fin_resumo_mes',
    'mcp_contas_do_dia',
    'mcp_mensalidades_do_mes',
    'mcp_alunos_ativos'
  ];
  -- Funções que o MCP pode chamar para GRAVAR (POST /rpc/<nome>). Cada uma checa
  -- permissão, registra em mcp_audit_log e exige confirmação em duas etapas.
  c_escrita constant text[] := array[
    'mcp_baixa_mensalidades_preparar',
    'mcp_baixa_mensalidades_confirmar'
  ];
  v_claims text := nullif(current_setting('request.jwt.claims', true), '');
  v_method text;
  v_path   text;
begin
  if v_claims is null or nullif(v_claims::jsonb ->> 'client_id', '') is null then
    return;                                   -- sessão do app / anon / service role
  end if;

  v_method := upper(coalesce(current_setting('request.method', true), ''));
  v_path   := coalesce(current_setting('request.path', true), '');

  if v_path = '/mcp_call_log' and v_method in ('GET', 'HEAD', 'POST') then
    return;
  end if;

  if v_path like '/rpc/%' then
    if v_method in ('GET', 'HEAD') and substr(v_path, 6) = any (c_leitura) then
      return;
    end if;
    if v_method = 'POST' and substr(v_path, 6) = any (c_escrita) then
      return;
    end if;
  end if;

  raise exception 'Clientes OAuth (MCP) só podem usar as funções aprovadas.'
    using errcode = '42501';
end;
$fn$;

comment on function public.mcp_somente_leitura() is
  'PostgREST db_pre_request: tokens OAuth (claim client_id) só chamam as RPCs das listas fechadas (leitura GET, escrita POST) + mcp_call_log.';

commit;

notify pgrst, 'reload config';
