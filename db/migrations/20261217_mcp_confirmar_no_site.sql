-- 2026-12-17 — MCP: a baixa de mensalidades passa a ser CONFIRMADA NO SITE
--
-- Motivo: no primeiro teste real a IA chamou "confirmar" sozinha, 3 s depois de
-- "preparar". A confirmação agora só vale vinda da sessão do site (sem claim
-- client_id): o MCP prepara e entrega um LINK; o usuário abre logado no fixdash,
-- vê o resumo e clica em Confirmar.
--
--   • mcp_baixa_mensalidades_preparar: código vale 15 min e guarda o client_id
--     (para a auditoria saber qual IA pediu).
--   • mcp_baixa_mensalidades_ver (nova): resumo para a tela de confirmação.
--   • mcp_baixa_mensalidades_confirmar: recusa tokens OAuth (dupla proteção — o
--     hook já não a lista desde 20261217_mcp_desliga_confirmar.sql).
--   • Auditoria grava o client_id de quem preparou + confirmado_no_site.
--
-- O hook NÃO muda: c_escrita continua só com mcp_baixa_mensalidades_preparar.
--
-- ROLLBACK: reaplicar as funções de 20261217_mcp_baixa_mensalidades.sql e
-- drop function public.mcp_baixa_mensalidades_ver(uuid).

begin;

alter table public.mcp_confirmacoes add column if not exists client_id text;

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
  v_expira timestamptz := now() + interval '15 minutes';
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
    insert into mcp_confirmacoes (acao, payload, expira_em, client_id)
    values ('baixa_mensalidades',
            jsonb_build_object('ids', to_jsonb(v_pend_ids), 'pago_em', v_data),
            v_expira,
            nullif(auth.jwt() ->> 'client_id', ''))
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
  v_conf   mcp_confirmacoes%rowtype;
  v_data   date;
  v_paid_at timestamptz;
  v_id     uuid;
  v_antes  payments%rowtype;
  v_feitas jsonb := '[]'::jsonb;
  v_ign    jsonb := '[]'::jsonb;
  v_total  numeric := 0;
begin
  -- Só a sessão do SITE confirma (o token OAuth do MCP tem client_id).
  if nullif(auth.jwt() ->> 'client_id', '') is not null then
    raise exception 'MCP: a confirmação só pode ser feita no fixdash, com você logado.';
  end if;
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
    values (v_conf.client_id, 'baixa_mensalidade', 'payments', v_id,
            jsonb_build_object('status', v_antes.status, 'paid_at', v_antes.paid_at, 'amount', v_antes.amount),
            jsonb_build_object('status', 'paid', 'paid_at', v_paid_at, 'amount', v_antes.amount,
                               'confirmado_no_site', true, 'codigo', v_conf.id));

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

create or replace function public.mcp_baixa_mensalidades_ver(p_codigo uuid)
returns jsonb
language plpgsql
stable
security invoker
set search_path = public
as $fn$
declare
  v_conf mcp_confirmacoes%rowtype;
  v_itens jsonb;
  v_total numeric;
begin
  if nullif(auth.jwt() ->> 'client_id', '') is not null then
    raise exception 'MCP: a confirmação só pode ser vista no fixdash, com você logado.';
  end if;

  select * into v_conf from mcp_confirmacoes
   where id = p_codigo and acao = 'baixa_mensalidades';
  if not found then
    raise exception 'MCP: código de confirmação inválido.';
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
           'id', p.id, 'aluno', p.student_name_snapshot, 'pagador', p.payer_name_snapshot,
           'competencia', to_char(p.competence_month, 'MM/YYYY'), 'vencimento', p.due_date,
           'valor', p.amount, 'status', p.status) order by p.student_name_snapshot), '[]'::jsonb),
         coalesce(sum(p.amount) filter (where p.status = 'pending'), 0)
    into v_itens, v_total
    from payments p
   where p.id in (select (jsonb_array_elements_text(v_conf.payload -> 'ids'))::uuid);

  return jsonb_build_object(
    'estado', case when v_conf.usado_em is not null then 'usado'
                    when v_conf.expira_em < now() then 'expirado'
                    else 'pendente' end,
    'criado_em', v_conf.created_at,
    'expira_em', v_conf.expira_em,
    'usado_em', v_conf.usado_em,
    'pago_em', v_conf.payload ->> 'pago_em',
    'mensalidades', v_itens,
    'total_pendente', v_total
  );
end;
$fn$;

revoke all on function public.mcp_baixa_mensalidades_ver(uuid) from public, anon;
grant execute on function public.mcp_baixa_mensalidades_ver(uuid) to authenticated;

commit;
