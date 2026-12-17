-- 2026-12-17 — MCP: funções de leitura das ferramentas (passo A da lista fechada)
--
-- Só ACRESCENTA funções (não muda nada existente). Aplicar ANTES do deploy do código
-- que as usa; o bloqueio vem depois, em 20261217_mcp_lista_fechada.sql (passo B).
--
-- As ferramentas contas_do_dia, mensalidades_do_mes e alunos_ativos passam a usar
-- estas funções (SECURITY INVOKER: o RLS do usuário continua valendo; elas só
-- escolhem as colunas mínimas). Sem acesso para anon.
--
-- ROLLBACK: drop function public.mcp_contas_do_dia(date),
--   public.mcp_mensalidades_do_mes(integer, integer), public.mcp_alunos_ativos();

begin;

-- ---------------------------------------------------------------------------
-- 1) Funções de leitura usadas pelas ferramentas
-- ---------------------------------------------------------------------------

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
    -- para o aviso "gastos recorrentes do mês ainda não gerados"
    'gastos_no_mes', (select count(*) from expense_entries e
                      where e.competence_month = date_trunc('month', p_data)::date),
    'modelos_ativos', (select count(*) from expense_templates t where t.active)
  );
$fn$;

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
             'student_name_snapshot', p.student_name_snapshot,
             'payer_name_snapshot', p.payer_name_snapshot, 'amount', p.amount,
             'status', p.status, 'due_date', p.due_date, 'paid_at', p.paid_at)
           order by p.student_name_snapshot)
    from payments p
    where p.competence_month = make_date(p_ano, p_mes, 1)
      and p.status <> 'canceled'), '[]'::jsonb);
end;
$fn$;

-- Só nome, mensalidade, dia de vencimento e nome do pagador.
-- NUNCA CPF, e-mail, telefone, endereço, nascimento ou foto.
create or replace function public.mcp_alunos_ativos()
returns jsonb
language sql
stable
security invoker
set search_path = public
as $fn$
  select coalesce(jsonb_agg(jsonb_build_object(
           'name', s.name, 'monthly_value', s.monthly_value,
           'due_day', s.due_day, 'payer_name', py.name)
         order by s.name), '[]'::jsonb)
  from students s
  left join payers py on py.id = s.payer_id
  where s.status = 'ativo';
$fn$;

revoke all on function public.mcp_contas_do_dia(date) from public, anon;
revoke all on function public.mcp_mensalidades_do_mes(integer, integer) from public, anon;
revoke all on function public.mcp_alunos_ativos() from public, anon;
grant execute on function public.mcp_contas_do_dia(date) to authenticated;
grant execute on function public.mcp_mensalidades_do_mes(integer, integer) to authenticated;
grant execute on function public.mcp_alunos_ativos() to authenticated;

commit;
