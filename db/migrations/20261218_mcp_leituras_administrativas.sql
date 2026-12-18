-- 2026-12-18 — MCP: leituras administrativas (somente leitura)
--
-- Novas leituras (c_leitura), todas SECURITY INVOKER (RLS do usuário vale):
--   • mcp_ficha_aluno(aluno)          — busca por id ou parte do nome; devolve
--     situação, mensalidade, pagador (só nome), turmas, frequência (90 dias),
--     mensalidades (12 meses para trás e 2 para frente) e o que está em aberto.
--     SEM dados pessoais: nada de CPF, e-mail, endereço, nascimento ou foto.
--     Vários alunos com o nome → devolve só a lista de candidatos (id, nome).
--   • mcp_repasse_professores(ano, mes) — repasse ESTIMADO (aulas × valor-hora)
--     no período de pagamento que termina no mês (mesma regra do resumo do mês).
--     Exige leitura do financeiro.
--   • mcp_pendencias_cadastro()       — o que falta nos cadastros (só id e nome):
--     alunos ativos sem pagador / valor / dia de vencimento / turma / mensalidade
--     no mês, sem aula há 30 dias; inativos com mensalidade em aberto; pagadores
--     de alunos ativos sem e-mail (só o fato, não o e-mail); turmas sem professor
--     ou sem alunos; professores ativos sem valor-hora.
--
-- ROLLBACK: reaplicar mcp_somente_leitura() de 20261217_mcp_gastos_outras_receitas.sql
-- e drop das 3 funções novas.

begin;

-- ---------------------------------------------------------------------------
-- 1) Ficha do aluno
-- ---------------------------------------------------------------------------

create or replace function public.mcp_ficha_aluno(p_aluno text)
returns jsonb
language plpgsql
stable
security invoker
set search_path = public
as $fn$
declare
  v_txt   text := btrim(coalesce(p_aluno, ''));
  v_hoje  date := (now() at time zone 'America/Sao_Paulo')::date;
  v_id    uuid;
  v_n     integer;
  v_like  text;
  s       record;
  v_freq  jsonb;
  v_pag   jsonb;
  v_aberto jsonb;
begin
  if length(v_txt) < 2 or length(v_txt) > 100 then
    raise exception 'MCP: informe o nome (ao menos 2 letras) ou o id do aluno.';
  end if;

  if v_txt ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    select st.id into v_id from students st where st.id = v_txt::uuid;
  else
    v_like := '%' || replace(replace(replace(lower(v_txt), '\', '\\'), '%', '\%'), '_', '\_') || '%';
    -- Nome exato (sem diferenciar maiúsculas) ganha de parcial.
    select st.id into v_id from students st where lower(st.name) = lower(v_txt) limit 2;
    get diagnostics v_n = row_count;
    if v_n <> 1 then
      v_id := null;
      select count(*) into v_n from students st where lower(st.name) like v_like;
      if v_n = 1 then
        select st.id into v_id from students st where lower(st.name) like v_like;
      elsif v_n > 1 then
        return jsonb_build_object(
          'encontrados', v_n,
          'candidatos', (select jsonb_agg(jsonb_build_object('id', c.id, 'nome', c.name, 'situacao', c.status)
                                          order by c.name)
                           from (select st.id, st.name, st.status from students st
                                  where lower(st.name) like v_like order by st.name limit 20) c),
          'proximo_passo', 'Vários alunos com esse nome: pergunte qual é e chame ficha_aluno com o id.');
      end if;
    end if;
  end if;

  if v_id is null then
    raise exception 'MCP: nenhum aluno encontrado com "%".', left(v_txt, 100);
  end if;

  select st.id, st.name, st.status, st.monthly_value, st.due_day,
         (st.created_at at time zone 'America/Sao_Paulo')::date as desde,
         py.name as pagador
    into s
    from students st left join payers py on py.id = st.payer_id
   where st.id = v_id;

  -- Frequência nos últimos 90 dias (aulas em que o aluno estava na lista).
  select jsonb_build_object(
           'aulas', count(*),
           'presencas', count(*) filter (where a.present),
           'faltas', count(*) filter (where not a.present),
           'percentual_presenca', case when count(*) > 0
                                       then round(100.0 * count(*) filter (where a.present) / count(*))
                                       end,
           'ultima_aula', max((se.date at time zone 'America/Sao_Paulo')::date),
           'ultima_presenca', max((se.date at time zone 'America/Sao_Paulo')::date) filter (where a.present))
    into v_freq
    from attendance a
    join sessions se on se.id = a.session_id
   where a.student_id = v_id
     and se.date >= now() - interval '90 days';

  select coalesce(jsonb_agg(jsonb_build_object(
           'id', p.id,
           'competencia', to_char(p.competence_month, 'YYYY-MM'),
           'vencimento', p.due_date,
           'valor', p.amount,
           'situacao', case when p.status = 'paid' then 'pago'
                            when p.status = 'canceled' then 'cancelado'
                            when p.due_date < v_hoje then 'atrasado' else 'pendente' end,
           'pago_em', (p.paid_at at time zone 'America/Sao_Paulo')::date,
           'pagador', p.payer_name_snapshot)
           order by p.due_date desc), '[]'::jsonb)
    into v_pag
    from (select * from payments
           where student_id = v_id
             and due_date between v_hoje - 366 and v_hoje + 62
           order by due_date desc limit 24) p;

  select jsonb_build_object(
           'em_aberto', jsonb_build_object('quantidade', count(*), 'total', coalesce(sum(amount), 0)),
           'atrasadas', jsonb_build_object('quantidade', count(*) filter (where due_date < v_hoje),
                                           'total', coalesce(sum(amount) filter (where due_date < v_hoje), 0)))
    into v_aberto
    from payments
   where student_id = v_id and status = 'pending';

  return jsonb_build_object(
    'id', s.id,
    'nome', s.name,
    'situacao', s.status,
    'cadastrado_em', s.desde,
    'mensalidade', jsonb_build_object('valor', s.monthly_value, 'dia_vencimento', s.due_day),
    'pagador', s.pagador,
    'turmas', (select coalesce(jsonb_agg(jsonb_build_object('id', t.id, 'nome', t.name, 'professor', te.name)
                                         order by t.name), '[]'::jsonb)
                 from turma_members tm
                 join turmas t on t.id = tm.turma_id
                 left join teachers te on te.id = t.teacher_id
                where tm.student_id = v_id and tm.status = 'ativo'),
    'frequencia_90_dias', v_freq,
    'financeiro', v_aberto,
    'mensalidades', v_pag,
    'avisos', case when s.status = 'inativo' and (v_aberto -> 'em_aberto' ->> 'quantidade')::int > 0
                   then jsonb_build_array('Aluno inativo com mensalidades em aberto (inativar não cancela as mensalidades).')
                   else '[]'::jsonb end);
end;
$fn$;

-- ---------------------------------------------------------------------------
-- 2) Repasse estimado aos professores
-- ---------------------------------------------------------------------------

create or replace function public.mcp_repasse_professores(
  p_ano integer default null, p_mes integer default null)
returns jsonb
language plpgsql
stable
security invoker
set search_path = public
as $fn$
declare
  v_hoje  date := (now() at time zone 'America/Sao_Paulo')::date;
  v_ano   integer := coalesce(p_ano, extract(year from v_hoje)::int);
  v_mes   integer := coalesce(p_mes, extract(month from v_hoje)::int);
  v_tenant uuid := current_tenant_id();
  v_per   record;
  v_lista jsonb;
  v_avisos jsonb := '[]'::jsonb;
begin
  if v_tenant is null or not is_admin_or_finance_read(v_tenant) then
    raise exception 'MCP: sem permissão para ver o financeiro.';
  end if;
  if v_mes not between 1 and 12 or v_ano not between 2020 and 2100 then
    raise exception 'MCP: mês (1–12) ou ano inválido.';
  end if;

  select * into v_per from fin_periodo_professores(v_ano, v_mes);

  select coalesce(jsonb_agg(jsonb_build_object(
           'professor', r.professor, 'aulas', r.aulas, 'horas', r.horas, 'valor_estimado', r.valor)
           order by r.professor), '[]'::jsonb)
    into v_lista
    from fin_repasse_professores(v_per.de, v_per.ate) r;

  if v_per.ate >= v_hoje then
    v_avisos := v_avisos || to_jsonb('Período ainda em andamento: o valor vai subir conforme novas aulas forem registradas.'::text);
  end if;

  select v_avisos || coalesce(jsonb_agg(to_jsonb(format(
           'Professor(a) %s está sem valor-hora cadastrado: o repasse dele(a) sai zerado.', t.name))), '[]'::jsonb)
    into v_avisos
    from teachers t
   where t.status = 'ativo'
     and coalesce(t.hourly_rate, 0) = 0
     and (coalesce(t.rate_mode, 'flat') <> 'by_size'
          or jsonb_array_length(coalesce(t.rate_rules, '[]'::jsonb)) = 0);

  return jsonb_build_object(
    'mes', v_mes, 'ano', v_ano,
    'periodo', jsonb_build_object('de', v_per.de, 'ate', v_per.ate),
    'criterio', 'ESTIMATIVA: aulas registradas no período × valor-hora do professor (pela regra de cada um). Não é pagamento lançado.',
    'professores', v_lista,
    'total_estimado', (select coalesce(sum((x ->> 'valor_estimado')::numeric), 0) from jsonb_array_elements(v_lista) x),
    'sem_aulas_no_periodo', (select coalesce(jsonb_agg(t.name order by t.name), '[]'::jsonb)
                               from teachers t
                              where t.status = 'ativo'
                                and not exists (select 1 from jsonb_array_elements(v_lista) x
                                                 where x ->> 'professor' = t.name)),
    'avisos', v_avisos);
end;
$fn$;

-- ---------------------------------------------------------------------------
-- 3) Pendências de cadastro
-- ---------------------------------------------------------------------------

create or replace function public.mcp_pendencias_cadastro()
returns jsonb
language sql
stable
security invoker
set search_path = public
as $fn$
  with hoje as (
    select (now() at time zone 'America/Sao_Paulo')::date as d
  ),
  ativos as (select * from students where status = 'ativo'),
  lista as (
    -- Cada pendência: (chave, ordem, id, nome, detalhe)
    select 'alunos_sem_pagador' k, a.id, a.name n, null::text det from ativos a where a.payer_id is null
    union all
    select 'alunos_sem_valor_mensalidade', a.id, a.name, null from ativos a where coalesce(a.monthly_value, 0) <= 0
    union all
    select 'alunos_sem_dia_vencimento', a.id, a.name, null from ativos a where a.due_day is null
    union all
    select 'alunos_sem_turma', a.id, a.name, null from ativos a
     where not exists (select 1 from turma_members tm where tm.student_id = a.id and tm.status = 'ativo')
    union all
    select 'alunos_sem_mensalidade_no_mes', a.id, a.name, null from ativos a, hoje
     where coalesce(a.monthly_value, 0) > 0
       and not exists (select 1 from payments p
                        where p.student_id = a.id
                          and p.competence_month = date_trunc('month', hoje.d)::date)
    union all
    select 'alunos_sem_aula_ha_30_dias', a.id, a.name,
           (select 'última aula: ' || coalesce(to_char(max((se.date at time zone 'America/Sao_Paulo')::date), 'DD/MM/YYYY'), 'nenhuma')
              from attendance at2 join sessions se on se.id = at2.session_id
             where at2.student_id = a.id)
      from ativos a
     where exists (select 1 from turma_members tm where tm.student_id = a.id and tm.status = 'ativo')
       and not exists (select 1 from attendance at2 join sessions se on se.id = at2.session_id
                        where at2.student_id = a.id and se.date >= now() - interval '30 days')
    union all
    select 'inativos_com_mensalidade_em_aberto', st.id, st.name,
           format('%s em aberto, total R$ %s', count(*), to_char(sum(p.amount), 'FM999G990D00'))
      from students st join payments p on p.student_id = st.id and p.status = 'pending'
     where st.status = 'inativo'
     group by st.id, st.name
    union all
    select 'pagadores_sem_email', py.id, py.name, null from payers py
     where coalesce(btrim(py.email), '') = ''
       and exists (select 1 from ativos a where a.payer_id = py.id)
    union all
    select 'turmas_sem_professor', t.id, t.name, null from turmas t
     where t.teacher_id is null
       and exists (select 1 from turma_members tm where tm.turma_id = t.id and tm.status = 'ativo')
    union all
    select 'turmas_sem_alunos', t.id, t.name, null from turmas t
     where not exists (select 1 from turma_members tm join students st on st.id = tm.student_id
                        where tm.turma_id = t.id and tm.status = 'ativo' and st.status = 'ativo')
    union all
    select 'professores_sem_valor_hora', t.id, t.name, null from teachers t
     where t.status = 'ativo'
       and coalesce(t.hourly_rate, 0) = 0
       and (coalesce(t.rate_mode, 'flat') <> 'by_size'
            or jsonb_array_length(coalesce(t.rate_rules, '[]'::jsonb)) = 0)
  ),
  grupos as (
    select k, count(*) qtd,
           jsonb_agg(jsonb_strip_nulls(jsonb_build_object('id', id, 'nome', n, 'detalhe', det)) order by n)
             filter (where rn <= 50) itens
      from (select l.*, row_number() over (partition by k order by n) rn from lista l) x
     group by k
  )
  select jsonb_build_object(
    'total_pendencias', coalesce((select sum(qtd) from grupos), 0),
    'pendencias', coalesce((select jsonb_object_agg(k, jsonb_build_object('quantidade', qtd, 'itens', itens)) from grupos), '{}'::jsonb),
    'observacao', 'Só aparecem os tipos com pendência (até 50 nomes por tipo). "alunos_sem_mensalidade_no_mes" considera o mês atual; ' ||
                  '"inativos_com_mensalidade_em_aberto": inativar o aluno não cancela as mensalidades.');
$fn$;

revoke all on function public.mcp_ficha_aluno(text) from public, anon;
revoke all on function public.mcp_repasse_professores(integer, integer) from public, anon;
revoke all on function public.mcp_pendencias_cadastro() from public, anon;
grant execute on function public.mcp_ficha_aluno(text) to authenticated;
grant execute on function public.mcp_repasse_professores(integer, integer) to authenticated;
grant execute on function public.mcp_pendencias_cadastro() to authenticated;

-- ---------------------------------------------------------------------------
-- 4) Hook: três leituras novas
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
    'mcp_alunos_ativos',
    'mcp_turmas',
    'mcp_aulas_da_turma',
    'mcp_lancamentos',
    'mcp_categorias_gasto',
    'mcp_ficha_aluno',
    'mcp_repasse_professores',
    'mcp_pendencias_cadastro'
  ];
  -- Funções que o MCP pode chamar para PREPARAR escritas (POST /rpc/<nome>).
  -- Nenhuma grava dado de negócio: só criam um pedido que o usuário confirma NO SITE.
  c_escrita constant text[] := array[
    'mcp_baixa_mensalidades_preparar',
    'mcp_registro_aula_preparar',
    'mcp_baixa_lancamentos_preparar',
    'mcp_lancamento_preparar'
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

commit;

notify pgrst, 'reload config';
