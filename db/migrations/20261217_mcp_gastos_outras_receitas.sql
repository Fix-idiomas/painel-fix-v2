-- 2026-12-17 — MCP: gastos e outras receitas — consultar, dar baixa e lançar
--
-- Mesmo molde: o MCP só PREPARA e devolve um link; o usuário confirma NO SITE
-- (o banco recusa confirmação vinda de token OAuth).
--
-- Leituras (c_leitura):
--   • mcp_lancamentos(tipo, de, ate, situacao) — gastos ou outras receitas por
--     período de vencimento, com id (para dar baixa); máx. 400 dias, 300 itens
--   • mcp_categorias_gasto()                   — categorias de gasto ativas
--   • mcp_contas_do_dia                        — passa a devolver o id de gastos e receitas
-- Escritas (c_escrita, só preparam):
--   • mcp_baixa_lancamentos_preparar(tipo, ids, pago_em)
--   • mcp_lancamento_preparar(tipo, descricao, valor, vencimento, categoria,
--                             centro_custo, pago_em)
-- Só no site: *_ver / *_confirmar + despacho nas genéricas mcp_confirmacao_*.
--
-- Regras (as do site): permissão de escrita no financeiro + tenant_can_write;
-- competência = mês do vencimento; gasto: categoria da lista (ou nenhuma),
-- centro PJ/PF (padrão PJ); outra receita: categoria livre, centro "extra";
-- valor > 0 e até 1.000.000; vencimento entre 1 ano atrás e 2 anos à frente;
-- pago_em (opcional no lançamento) não futuro. Aviso (não bloqueio) de possível
-- duplicidade: mesmo tipo, valor e vencimento com descrição igual.
--
-- ROLLBACK: reaplicar mcp_somente_leitura(), mcp_contas_do_dia() e
-- mcp_confirmacao_ver/_confirmar de 20261217_mcp_registro_aulas.sql /
-- 20261217_mcp_baixa_mensalidades.sql; drop das funções novas.

begin;

-- ---------------------------------------------------------------------------
-- 0) Utilitário: tipo válido
-- ---------------------------------------------------------------------------

create or replace function public._mcp_tipo_lancamento(p_tipo text)
returns text
language plpgsql
immutable
set search_path = public
as $fn$
begin
  if p_tipo in ('gasto', 'outra_receita') then
    return p_tipo;
  end if;
  raise exception 'MCP: tipo deve ser "gasto" ou "outra_receita".';
end;
$fn$;

-- ---------------------------------------------------------------------------
-- 1) Leituras
-- ---------------------------------------------------------------------------

create or replace function public.mcp_categorias_gasto()
returns jsonb
language sql
stable
security invoker
set search_path = public
as $fn$
  select coalesce(jsonb_agg(c.name order by c.name), '[]'::jsonb)
  from expense_categories c where c.active;
$fn$;

create or replace function public.mcp_lancamentos(
  p_tipo text,
  p_de date default null,
  p_ate date default null,
  p_situacao text default 'todos'
)
returns jsonb
language plpgsql
stable
security invoker
set search_path = public
as $fn$
declare
  v_tipo text := _mcp_tipo_lancamento(p_tipo);
  v_hoje date := (now() at time zone 'America/Sao_Paulo')::date;
  v_de   date := coalesce(p_de, date_trunc('month', (now() at time zone 'America/Sao_Paulo'))::date);
  v_ate  date := coalesce(p_ate, (date_trunc('month', coalesce(p_de, (now() at time zone 'America/Sao_Paulo')::date)) + interval '1 month - 1 day')::date);
  v_sit  text := coalesce(p_situacao, 'todos');
  v_itens jsonb;
  v_n    integer;
begin
  if v_sit not in ('todos', 'pendentes', 'atrasados', 'pagos') then
    raise exception 'MCP: situação deve ser todos, pendentes, atrasados ou pagos.';
  end if;
  if v_ate < v_de then
    raise exception 'MCP: a data final é anterior à inicial.';
  end if;
  if v_ate - v_de > 400 then
    raise exception 'MCP: período máximo de 400 dias.';
  end if;

  with base as (
    select e.id, e.title_snapshot as descricao, e.category as categoria, e.cost_center as centro_custo,
           e.amount as valor, e.due_date as vencimento, e.status, e.paid_at
    from expense_entries e
    where v_tipo = 'gasto' and e.due_date between v_de and v_ate and e.status <> 'canceled'
    union all
    select r.id, r.title, r.category, r.cost_center, r.amount, r.due_date, r.status, r.paid_at
    from other_revenues r
    where v_tipo = 'outra_receita' and r.due_date between v_de and v_ate and r.status <> 'canceled'
  ), filtrada as (
    select * from base
    where v_sit = 'todos'
       or (v_sit = 'pendentes' and status = 'pending')
       or (v_sit = 'atrasados' and status = 'pending' and vencimento < v_hoje)
       or (v_sit = 'pagos' and status = 'paid')
  )
  select count(*),
         coalesce((select jsonb_agg(jsonb_build_object(
                     'id', f.id, 'descricao', f.descricao, 'categoria', f.categoria,
                     'centro_custo', f.centro_custo, 'valor', f.valor, 'vencimento', f.vencimento,
                     'situacao', case when f.status = 'paid' then 'pago'
                                      when f.vencimento < v_hoje then 'atrasado' else 'pendente' end,
                     'pago_em', (f.paid_at at time zone 'America/Sao_Paulo')::date)
                     order by f.vencimento, f.descricao)
                   from (select * from filtrada order by vencimento, descricao limit 300) f), '[]'::jsonb)
    into v_n, v_itens
  from filtrada;

  return jsonb_build_object(
    'tipo', v_tipo, 'de', v_de, 'ate', v_ate, 'situacao', v_sit,
    'quantidade', v_n,
    'total', (select coalesce(sum((x ->> 'valor')::numeric), 0) from jsonb_array_elements(v_itens) x),
    'itens', v_itens,
    'avisos', case when v_n > 300
                   then jsonb_build_array(format('Lista limitada a 300 itens (há %s). Use um período menor.', v_n))
                   else '[]'::jsonb end);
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
               'id', e.id,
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
               'id', r.id,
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
-- 2) Baixa de gastos / outras receitas
-- ---------------------------------------------------------------------------

-- Itens (gasto ou outra receita) pelos ids, sob RLS. Interna.
create or replace function public._mcp_lancamentos_itens(p_tipo text, p_ids uuid[])
returns jsonb
language sql
stable
security invoker
set search_path = public
as $fn$
  select coalesce(jsonb_agg(x order by x ->> 'vencimento', x ->> 'descricao'), '[]'::jsonb)
  from (
    select jsonb_build_object('id', e.id, 'descricao', e.title_snapshot, 'categoria', e.category,
                              'centro_custo', e.cost_center, 'vencimento', e.due_date,
                              'valor', e.amount, 'status', e.status) x
    from expense_entries e where p_tipo = 'gasto' and e.id = any (p_ids)
    union all
    select jsonb_build_object('id', r.id, 'descricao', r.title, 'categoria', r.category,
                              'centro_custo', r.cost_center, 'vencimento', r.due_date,
                              'valor', r.amount, 'status', r.status)
    from other_revenues r where p_tipo = 'outra_receita' and r.id = any (p_ids)
  ) q;
$fn$;

create or replace function public._mcp_checa_financeiro_escrita()
returns void
language plpgsql
stable
security invoker
set search_path = public
as $fn$
declare
  v_tenant uuid := current_tenant_id();
begin
  if v_tenant is null or not is_admin_or_finance_write(v_tenant) then
    raise exception 'MCP: você não tem permissão de escrita no financeiro.';
  end if;
  if not tenant_can_write() then
    raise exception 'MCP: a assinatura da escola não permite alterações no momento.';
  end if;
end;
$fn$;

create or replace function public.mcp_baixa_lancamentos_preparar(p_tipo text, p_ids uuid[], p_pago_em date default null)
returns jsonb
language plpgsql
volatile
security invoker
set search_path = public
as $fn$
declare
  v_tipo   text := _mcp_tipo_lancamento(p_tipo);
  v_hoje   date := (now() at time zone 'America/Sao_Paulo')::date;
  v_data   date := coalesce(p_pago_em, (now() at time zone 'America/Sao_Paulo')::date);
  v_ids    uuid[];
  v_itens  jsonb;
  v_pend   uuid[];
  v_codigo uuid;
  v_expira timestamptz := now() + interval '15 minutes';
begin
  perform _mcp_checa_financeiro_escrita();

  select array_agg(distinct x) into v_ids from unnest(p_ids) x where x is not null;
  if v_ids is null or cardinality(v_ids) = 0 then
    raise exception 'MCP: informe ao menos um lançamento.';
  end if;
  if cardinality(v_ids) > 50 then
    raise exception 'MCP: no máximo 50 lançamentos por vez.';
  end if;
  if v_data > v_hoje then
    raise exception 'MCP: a data do pagamento não pode ser futura.';
  end if;
  if v_data < v_hoje - 366 then
    raise exception 'MCP: a data do pagamento não pode ser de mais de 1 ano atrás.';
  end if;

  v_itens := _mcp_lancamentos_itens(v_tipo, v_ids);
  select array_agg((x ->> 'id')::uuid) into v_pend
  from jsonb_array_elements(v_itens) x where x ->> 'status' = 'pending';

  if v_pend is not null then
    insert into mcp_confirmacoes (acao, payload, expira_em, client_id)
    values ('baixa_lancamentos',
            jsonb_build_object('tipo', v_tipo, 'ids', to_jsonb(v_pend), 'pago_em', v_data),
            v_expira, nullif(auth.jwt() ->> 'client_id', ''))
    returning id into v_codigo;
  end if;

  return jsonb_build_object(
    'codigo_confirmacao', v_codigo,
    'expira_em', v_expira,
    'tipo', v_tipo,
    'pago_em', v_data,
    'quantidade', coalesce(cardinality(v_pend), 0),
    'total', (select coalesce(sum((x ->> 'valor')::numeric), 0) from jsonb_array_elements(v_itens) x where x ->> 'status' = 'pending'),
    'lancamentos', (select coalesce(jsonb_agg(x), '[]'::jsonb) from jsonb_array_elements(v_itens) x where x ->> 'status' = 'pending'),
    'ignorados', (select coalesce(jsonb_agg(jsonb_build_object('id', x ->> 'id', 'descricao', x ->> 'descricao',
                     'motivo', case x ->> 'status' when 'paid' then 'já está pago' when 'canceled' then 'está cancelado'
                                   else 'status ' || (x ->> 'status') end)), '[]'::jsonb)
                  from jsonb_array_elements(v_itens) x where x ->> 'status' <> 'pending'),
    'nao_encontrados', cardinality(v_ids) - jsonb_array_length(v_itens)
  );
end;
$fn$;

create or replace function public.mcp_baixa_lancamentos_ver(p_codigo uuid)
returns jsonb
language plpgsql
stable
security invoker
set search_path = public
as $fn$
declare
  v_conf  mcp_confirmacoes%rowtype;
  v_itens jsonb;
begin
  if nullif(auth.jwt() ->> 'client_id', '') is not null then
    raise exception 'MCP: a confirmação só pode ser vista no fixdash, com você logado.';
  end if;
  select * into v_conf from mcp_confirmacoes where id = p_codigo and acao = 'baixa_lancamentos';
  if not found then
    raise exception 'MCP: código de confirmação inválido.';
  end if;
  v_itens := _mcp_lancamentos_itens(v_conf.payload ->> 'tipo',
               array(select (jsonb_array_elements_text(v_conf.payload -> 'ids'))::uuid));
  return jsonb_build_object(
    'estado', case when v_conf.usado_em is not null then 'usado'
                   when v_conf.expira_em < now() then 'expirado' else 'pendente' end,
    'criado_em', v_conf.created_at, 'expira_em', v_conf.expira_em, 'usado_em', v_conf.usado_em,
    'tipo', v_conf.payload ->> 'tipo',
    'pago_em', v_conf.payload ->> 'pago_em',
    'lancamentos', v_itens,
    'total_pendente', (select coalesce(sum((x ->> 'valor')::numeric), 0) from jsonb_array_elements(v_itens) x where x ->> 'status' = 'pending'));
end;
$fn$;

create or replace function public.mcp_baixa_lancamentos_confirmar(p_codigo uuid)
returns jsonb
language plpgsql
volatile
security invoker
set search_path = public
as $fn$
declare
  v_conf    mcp_confirmacoes%rowtype;
  v_tipo    text;
  v_data    date;
  v_paid_at timestamptz;
  v_id      uuid;
  v_status  text;
  v_desc    text;
  v_valor   numeric;
  v_feitos  jsonb := '[]'::jsonb;
  v_ign     jsonb := '[]'::jsonb;
  v_total   numeric := 0;
begin
  if nullif(auth.jwt() ->> 'client_id', '') is not null then
    raise exception 'MCP: a confirmação só pode ser feita no fixdash, com você logado.';
  end if;
  perform _mcp_checa_financeiro_escrita();

  select * into v_conf from mcp_confirmacoes
   where id = p_codigo and acao = 'baixa_lancamentos' for update;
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

  v_tipo := v_conf.payload ->> 'tipo';
  v_data := (v_conf.payload ->> 'pago_em')::date;
  v_paid_at := case when v_data = (now() at time zone 'America/Sao_Paulo')::date then now()
                    else (v_data + time '12:00') at time zone 'America/Sao_Paulo' end;

  for v_id in select (jsonb_array_elements_text(v_conf.payload -> 'ids'))::uuid loop
    v_status := null;
    if v_tipo = 'gasto' then
      select status, title_snapshot, amount into v_status, v_desc, v_valor from expense_entries where id = v_id for update;
    else
      select status, title, amount into v_status, v_desc, v_valor from other_revenues where id = v_id for update;
    end if;
    if v_status is distinct from 'pending' then
      v_ign := v_ign || jsonb_build_object('id', v_id, 'descricao', v_desc, 'motivo', 'deixou de estar pendente');
      continue;
    end if;

    if v_tipo = 'gasto' then
      update expense_entries set status = 'paid', paid_at = v_paid_at, canceled_at = null, cancel_note = null where id = v_id;
    else
      update other_revenues set status = 'paid', paid_at = v_paid_at, canceled_at = null, cancel_note = null where id = v_id;
    end if;

    insert into mcp_audit_log (client_id, acao, tabela, registro_id, antes, depois)
    values (v_conf.client_id, 'baixa_' || v_tipo,
            case v_tipo when 'gasto' then 'expense_entries' else 'other_revenues' end, v_id,
            jsonb_build_object('status', 'pending', 'paid_at', null, 'amount', v_valor),
            jsonb_build_object('status', 'paid', 'paid_at', v_paid_at, 'amount', v_valor,
                               'confirmado_no_site', true, 'codigo', v_conf.id));

    v_feitos := v_feitos || jsonb_build_object('id', v_id, 'descricao', v_desc, 'valor', v_valor);
    v_total := v_total + v_valor;
  end loop;

  return jsonb_build_object('tipo', v_tipo, 'baixados', jsonb_array_length(v_feitos), 'total', v_total,
                            'pago_em', v_data, 'lancamentos', v_feitos, 'ignorados', v_ign);
end;
$fn$;

-- ---------------------------------------------------------------------------
-- 3) Novo lançamento (gasto ou outra receita)
-- ---------------------------------------------------------------------------

-- Resumo do novo lançamento + avisos (usado por preparar e ver). Interna.
create or replace function public._mcp_lancamento_resumo(p_payload jsonb)
returns jsonb
language plpgsql
stable
security invoker
set search_path = public
as $fn$
declare
  v_tipo  text := p_payload ->> 'tipo';
  v_venc  date := (p_payload ->> 'vencimento')::date;
  v_valor numeric := (p_payload ->> 'valor')::numeric;
  v_desc  text := p_payload ->> 'descricao';
  v_dupl  integer;
begin
  if v_tipo = 'gasto' then
    select count(*) into v_dupl from expense_entries
     where due_date = v_venc and amount = v_valor and status <> 'canceled'
       and lower(trim(title_snapshot)) = lower(trim(v_desc));
  else
    select count(*) into v_dupl from other_revenues
     where due_date = v_venc and amount = v_valor and status <> 'canceled'
       and lower(trim(title)) = lower(trim(v_desc));
  end if;

  return jsonb_build_object(
    'tipo', v_tipo,
    'descricao', v_desc,
    'valor', v_valor,
    'vencimento', v_venc,
    'competencia', to_char(v_venc, 'MM/YYYY'),
    'categoria', p_payload ->> 'categoria',
    'centro_custo', p_payload ->> 'centro_custo',
    'pago_em', p_payload ->> 'pago_em',
    'avisos', case when v_dupl > 0
                   then jsonb_build_array(format('Já existe %s lançamento(s) igual(is) (mesma descrição, valor e vencimento). Confira para não lançar em dobro.', v_dupl))
                   else '[]'::jsonb end);
end;
$fn$;

create or replace function public.mcp_lancamento_preparar(
  p_tipo text,
  p_descricao text,
  p_valor numeric,
  p_vencimento date,
  p_categoria text default null,
  p_centro_custo text default null,
  p_pago_em date default null
)
returns jsonb
language plpgsql
volatile
security invoker
set search_path = public
as $fn$
declare
  v_tipo   text := _mcp_tipo_lancamento(p_tipo);
  v_hoje   date := (now() at time zone 'America/Sao_Paulo')::date;
  v_desc   text := nullif(trim(p_descricao), '');
  v_cat    text := nullif(trim(p_categoria), '');
  v_centro text;
  v_payload jsonb;
  v_codigo uuid;
  v_expira timestamptz := now() + interval '15 minutes';
begin
  perform _mcp_checa_financeiro_escrita();

  if v_desc is null then
    raise exception 'MCP: informe a descrição.';
  end if;
  if length(v_desc) > 200 then
    raise exception 'MCP: descrição muito longa (máximo 200 caracteres).';
  end if;
  if p_valor is null or p_valor <= 0 or p_valor > 1000000 then
    raise exception 'MCP: valor deve ser maior que 0 e até 1.000.000.';
  end if;
  if p_vencimento is null then
    raise exception 'MCP: informe o vencimento.';
  end if;
  if p_vencimento < v_hoje - 366 or p_vencimento > v_hoje + 731 then
    raise exception 'MCP: vencimento deve estar entre 1 ano atrás e 2 anos à frente.';
  end if;
  if p_pago_em is not null and p_pago_em > v_hoje then
    raise exception 'MCP: a data do pagamento não pode ser futura.';
  end if;
  if p_pago_em is not null and p_pago_em < v_hoje - 366 then
    raise exception 'MCP: a data do pagamento não pode ser de mais de 1 ano atrás.';
  end if;

  if v_tipo = 'gasto' then
    v_centro := upper(coalesce(nullif(trim(p_centro_custo), ''), 'PJ'));
    if v_centro not in ('PJ', 'PF') then
      raise exception 'MCP: centro de custo do gasto deve ser PJ ou PF.';
    end if;
    if v_cat is not null then
      select c.name into v_cat from expense_categories c
       where c.active and lower(c.name) = lower(v_cat) limit 1;
      if v_cat is null then
        raise exception 'MCP: categoria "%" não existe. Use uma das categorias de gasto cadastradas.', trim(p_categoria);
      end if;
    end if;
  else
    v_centro := 'extra';
    if v_cat is not null and length(v_cat) > 60 then
      raise exception 'MCP: categoria muito longa (máximo 60 caracteres).';
    end if;
  end if;

  v_payload := jsonb_build_object(
    'tipo', v_tipo, 'descricao', v_desc, 'valor', round(p_valor, 2), 'vencimento', p_vencimento,
    'categoria', v_cat, 'centro_custo', v_centro, 'pago_em', p_pago_em);

  insert into mcp_confirmacoes (acao, payload, expira_em, client_id)
  values ('novo_lancamento', v_payload, v_expira, nullif(auth.jwt() ->> 'client_id', ''))
  returning id into v_codigo;

  return _mcp_lancamento_resumo(v_payload)
         || jsonb_build_object('codigo_confirmacao', v_codigo, 'expira_em', v_expira);
end;
$fn$;

create or replace function public.mcp_lancamento_ver(p_codigo uuid)
returns jsonb
language plpgsql
stable
security invoker
set search_path = public
as $fn$
declare
  v_conf mcp_confirmacoes%rowtype;
begin
  if nullif(auth.jwt() ->> 'client_id', '') is not null then
    raise exception 'MCP: a confirmação só pode ser vista no fixdash, com você logado.';
  end if;
  select * into v_conf from mcp_confirmacoes where id = p_codigo and acao = 'novo_lancamento';
  if not found then
    raise exception 'MCP: código de confirmação inválido.';
  end if;
  return _mcp_lancamento_resumo(v_conf.payload) || jsonb_build_object(
    'estado', case when v_conf.usado_em is not null then 'usado'
                   when v_conf.expira_em < now() then 'expirado' else 'pendente' end,
    'criado_em', v_conf.created_at, 'expira_em', v_conf.expira_em, 'usado_em', v_conf.usado_em);
end;
$fn$;

create or replace function public.mcp_lancamento_confirmar(p_codigo uuid)
returns jsonb
language plpgsql
volatile
security invoker
set search_path = public
as $fn$
declare
  v_conf    mcp_confirmacoes%rowtype;
  p         jsonb;
  v_venc    date;
  v_pago    date;
  v_paid_at timestamptz;
  v_id      uuid;
begin
  if nullif(auth.jwt() ->> 'client_id', '') is not null then
    raise exception 'MCP: a confirmação só pode ser feita no fixdash, com você logado.';
  end if;
  perform _mcp_checa_financeiro_escrita();

  select * into v_conf from mcp_confirmacoes
   where id = p_codigo and acao = 'novo_lancamento' for update;
  if not found then
    raise exception 'MCP: código de confirmação inválido.';
  end if;
  if v_conf.usado_em is not null then
    raise exception 'MCP: este código já foi usado; nada foi lançado de novo.';
  end if;
  if v_conf.expira_em < now() then
    raise exception 'MCP: o código de confirmação expirou; prepare o lançamento de novo.';
  end if;
  update mcp_confirmacoes set usado_em = now() where id = v_conf.id;

  p := v_conf.payload;
  v_venc := (p ->> 'vencimento')::date;
  v_pago := (p ->> 'pago_em')::date;
  v_paid_at := case when v_pago is null then null
                    when v_pago = (now() at time zone 'America/Sao_Paulo')::date then now()
                    else (v_pago + time '12:00') at time zone 'America/Sao_Paulo' end;

  if p ->> 'tipo' = 'gasto' then
    insert into expense_entries (template_id, title_snapshot, category, amount, competence_month, due_date,
                                 status, paid_at, cost_center)
    values (null, p ->> 'descricao', p ->> 'categoria', (p ->> 'valor')::numeric,
            date_trunc('month', v_venc)::date, v_venc,
            case when v_paid_at is null then 'pending' else 'paid' end, v_paid_at, p ->> 'centro_custo')
    returning id into v_id;
  else
    insert into other_revenues (title, category, amount, competence_month, due_date, status, paid_at, cost_center)
    values (p ->> 'descricao', p ->> 'categoria', (p ->> 'valor')::numeric,
            date_trunc('month', v_venc)::date, v_venc,
            case when v_paid_at is null then 'pending' else 'paid' end, v_paid_at, 'extra')
    returning id into v_id;
  end if;

  insert into mcp_audit_log (client_id, acao, tabela, registro_id, antes, depois)
  values (v_conf.client_id, 'novo_' || (p ->> 'tipo'),
          case p ->> 'tipo' when 'gasto' then 'expense_entries' else 'other_revenues' end, v_id, null,
          p || jsonb_build_object('paid_at', v_paid_at, 'confirmado_no_site', true, 'codigo', v_conf.id));

  return jsonb_build_object('id', v_id, 'tipo', p ->> 'tipo', 'descricao', p ->> 'descricao',
                            'valor', (p ->> 'valor')::numeric, 'vencimento', v_venc, 'pago_em', v_pago);
end;
$fn$;

-- ---------------------------------------------------------------------------
-- 4) Genéricas do site: despacham também as novas ações
-- ---------------------------------------------------------------------------

create or replace function public.mcp_confirmacao_ver(p_codigo uuid)
returns jsonb
language plpgsql
stable
security invoker
set search_path = public
as $fn$
declare
  v_acao text;
begin
  if nullif(auth.jwt() ->> 'client_id', '') is not null then
    raise exception 'MCP: a confirmação só pode ser vista no fixdash, com você logado.';
  end if;
  select acao into v_acao from mcp_confirmacoes where id = p_codigo;
  if v_acao = 'baixa_mensalidades' then
    return mcp_baixa_mensalidades_ver(p_codigo) || jsonb_build_object('acao', v_acao);
  elsif v_acao = 'registro_aula' then
    return mcp_registro_aula_ver(p_codigo) || jsonb_build_object('acao', v_acao);
  elsif v_acao = 'baixa_lancamentos' then
    return mcp_baixa_lancamentos_ver(p_codigo) || jsonb_build_object('acao', v_acao);
  elsif v_acao = 'novo_lancamento' then
    return mcp_lancamento_ver(p_codigo) || jsonb_build_object('acao', v_acao);
  end if;
  raise exception 'MCP: código de confirmação inválido.';
end;
$fn$;

create or replace function public.mcp_confirmacao_confirmar(p_codigo uuid)
returns jsonb
language plpgsql
volatile
security invoker
set search_path = public
as $fn$
declare
  v_acao text;
begin
  if nullif(auth.jwt() ->> 'client_id', '') is not null then
    raise exception 'MCP: a confirmação só pode ser feita no fixdash, com você logado.';
  end if;
  select acao into v_acao from mcp_confirmacoes where id = p_codigo;
  if v_acao = 'baixa_mensalidades' then
    return mcp_baixa_mensalidades_confirmar(p_codigo) || jsonb_build_object('acao', v_acao);
  elsif v_acao = 'registro_aula' then
    return mcp_registro_aula_confirmar(p_codigo) || jsonb_build_object('acao', v_acao);
  elsif v_acao = 'baixa_lancamentos' then
    return mcp_baixa_lancamentos_confirmar(p_codigo) || jsonb_build_object('acao', v_acao);
  elsif v_acao = 'novo_lancamento' then
    return mcp_lancamento_confirmar(p_codigo) || jsonb_build_object('acao', v_acao);
  end if;
  raise exception 'MCP: código de confirmação inválido.';
end;
$fn$;

-- ---------------------------------------------------------------------------
-- 5) Permissões
-- ---------------------------------------------------------------------------

do $g$
declare
  f text;
begin
  foreach f in array array[
    'public._mcp_tipo_lancamento(text)',
    'public.mcp_categorias_gasto()',
    'public.mcp_lancamentos(text, date, date, text)',
    'public._mcp_lancamentos_itens(text, uuid[])',
    'public._mcp_checa_financeiro_escrita()',
    'public.mcp_baixa_lancamentos_preparar(text, uuid[], date)',
    'public.mcp_baixa_lancamentos_ver(uuid)',
    'public.mcp_baixa_lancamentos_confirmar(uuid)',
    'public._mcp_lancamento_resumo(jsonb)',
    'public.mcp_lancamento_preparar(text, text, numeric, date, text, text, date)',
    'public.mcp_lancamento_ver(uuid)',
    'public.mcp_lancamento_confirmar(uuid)'
  ] loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end
$g$;

-- ---------------------------------------------------------------------------
-- 6) Hook: novas leituras e escritas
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
    'mcp_categorias_gasto'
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
