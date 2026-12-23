-- 2026-12-23 — MCP: novo gasto / outra receita PARCELADO num único link
--
-- preparar_lancamento ganha p_parcelas (1–48, padrão 1). Um único pedido (e um
-- único link de confirmação no site) cria a série inteira, numa transação só:
--   • parcela k vence no mesmo dia, k-1 meses depois do 1º vencimento
--     (dia 29–31 em mês mais curto cai no último dia do mês);
--   • valor informado = valor de CADA parcela (igual ao site);
--   • título com sufixo "(k/N)" (igual ao site);
--   • outra receita: installment_index/installments_total/recurrence_kind =
--     'installments' — o "cancelar parcelas futuras" do site reconhece a série;
--   • pago_em (opcional) marca só a 1ª parcela como paga.
--
-- ROLLBACK: drop function public.mcp_lancamento_preparar(text, text, numeric, date, text, text, date, integer);
-- e reaplicar mcp_lancamento_preparar/_confirmar e _mcp_lancamento_resumo de
-- 20261217_mcp_gastos_outras_receitas.sql.

begin;

-- ---------------------------------------------------------------------------
-- 1) Resumo (usado pelo preparar e pela página do site)
-- ---------------------------------------------------------------------------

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
  v_n     integer := greatest(coalesce((p_payload ->> 'parcelas')::int, 1), 1);
  v_tit1  text;
  v_dupl  integer;
begin
  v_tit1 := case when v_n > 1 then format('%s (1/%s)', v_desc, v_n) else v_desc end;

  if v_tipo = 'gasto' then
    select count(*) into v_dupl from expense_entries
     where due_date = v_venc and amount = v_valor and status <> 'canceled'
       and lower(trim(title_snapshot)) in (lower(trim(v_desc)), lower(trim(v_tit1)));
  else
    select count(*) into v_dupl from other_revenues
     where due_date = v_venc and amount = v_valor and status <> 'canceled'
       and lower(trim(title)) in (lower(trim(v_desc)), lower(trim(v_tit1)));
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
    'parcelas', v_n,
    'total', v_valor * v_n,
    'lista_parcelas', case when v_n > 1 then (
        select jsonb_agg(jsonb_build_object(
                 'parcela', format('%s/%s', k, v_n),
                 'vencimento', (v_venc + make_interval(months => k - 1))::date,
                 'valor', v_valor,
                 'pago_em', case when k = 1 then p_payload ->> 'pago_em' end)
               order by k)
          from generate_series(1, v_n) k)
      else null end,
    'avisos', case when v_dupl > 0
                   then jsonb_build_array(format('Já existe %s lançamento(s) igual(is) (mesma descrição, valor e vencimento). Confira para não lançar em dobro.', v_dupl))
                   else '[]'::jsonb end);
end;
$fn$;

-- ---------------------------------------------------------------------------
-- 2) Preparar (assinatura nova, com p_parcelas)
-- ---------------------------------------------------------------------------

drop function if exists public.mcp_lancamento_preparar(text, text, numeric, date, text, text, date);

create or replace function public.mcp_lancamento_preparar(
  p_tipo text,
  p_descricao text,
  p_valor numeric,
  p_vencimento date,
  p_categoria text default null,
  p_centro_custo text default null,
  p_pago_em date default null,
  p_parcelas integer default 1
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
  v_n      integer := coalesce(p_parcelas, 1);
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
  if v_n < 1 or v_n > 48 then
    raise exception 'MCP: número de parcelas deve ser de 1 a 48.';
  end if;
  if p_vencimento is null then
    raise exception 'MCP: informe o vencimento.';
  end if;
  if p_vencimento < v_hoje - 366 or p_vencimento > v_hoje + 731 then
    raise exception 'MCP: vencimento (da 1ª parcela) deve estar entre 1 ano atrás e 2 anos à frente.';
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
    'categoria', v_cat, 'centro_custo', v_centro, 'pago_em', p_pago_em, 'parcelas', v_n);

  insert into mcp_confirmacoes (acao, payload, expira_em, client_id)
  values ('novo_lancamento', v_payload, v_expira, nullif(auth.jwt() ->> 'client_id', ''))
  returning id into v_codigo;

  return _mcp_lancamento_resumo(v_payload)
         || jsonb_build_object('codigo_confirmacao', v_codigo, 'expira_em', v_expira);
end;
$fn$;

-- ---------------------------------------------------------------------------
-- 3) Confirmar (só no site): cria a série inteira numa transação
-- ---------------------------------------------------------------------------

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
  v_venc1   date;
  v_venc    date;
  v_pago    date;
  v_paid_at timestamptz;
  v_n       integer;
  v_titulo  text;
  v_id      uuid;
  v_ids     uuid[] := '{}';
  k         integer;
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
  v_venc1 := (p ->> 'vencimento')::date;
  v_pago := (p ->> 'pago_em')::date;
  v_n := greatest(coalesce((p ->> 'parcelas')::int, 1), 1);

  for k in 1 .. v_n loop
    v_venc := (v_venc1 + make_interval(months => k - 1))::date;
    v_titulo := case when v_n > 1 then format('%s (%s/%s)', p ->> 'descricao', k, v_n) else p ->> 'descricao' end;
    -- pago_em vale só para a 1ª parcela
    v_paid_at := case when k > 1 or v_pago is null then null
                      when v_pago = (now() at time zone 'America/Sao_Paulo')::date then now()
                      else (v_pago + time '12:00') at time zone 'America/Sao_Paulo' end;

    if p ->> 'tipo' = 'gasto' then
      insert into expense_entries (template_id, title_snapshot, category, amount, competence_month, due_date,
                                   status, paid_at, cost_center)
      values (null, v_titulo, p ->> 'categoria', (p ->> 'valor')::numeric,
              date_trunc('month', v_venc)::date, v_venc,
              case when v_paid_at is null then 'pending' else 'paid' end, v_paid_at, p ->> 'centro_custo')
      returning id into v_id;
    else
      insert into other_revenues (title, category, amount, competence_month, due_date, status, paid_at, cost_center,
                                  installment_index, installments_total, recurrence_kind)
      values (v_titulo, p ->> 'categoria', (p ->> 'valor')::numeric,
              date_trunc('month', v_venc)::date, v_venc,
              case when v_paid_at is null then 'pending' else 'paid' end, v_paid_at, 'extra',
              case when v_n > 1 then k end, case when v_n > 1 then v_n end,
              case when v_n > 1 then 'installments' end)
      returning id into v_id;
    end if;

    v_ids := v_ids || v_id;

    insert into mcp_audit_log (client_id, acao, tabela, registro_id, antes, depois)
    values (v_conf.client_id, 'novo_' || (p ->> 'tipo'),
            case p ->> 'tipo' when 'gasto' then 'expense_entries' else 'other_revenues' end, v_id, null,
            p || jsonb_build_object('parcela', k, 'vencimento_parcela', v_venc, 'titulo', v_titulo,
                                    'paid_at', v_paid_at, 'confirmado_no_site', true, 'codigo', v_conf.id));
  end loop;

  return jsonb_build_object('id', v_ids[1], 'ids', to_jsonb(v_ids), 'tipo', p ->> 'tipo',
                            'descricao', p ->> 'descricao', 'valor', (p ->> 'valor')::numeric,
                            'parcelas', v_n, 'total', (p ->> 'valor')::numeric * v_n,
                            'vencimento', v_venc1,
                            'ultimo_vencimento', (v_venc1 + make_interval(months => v_n - 1))::date,
                            'pago_em', v_pago);
end;
$fn$;

revoke all on function public._mcp_lancamento_resumo(jsonb) from public, anon;
revoke all on function public.mcp_lancamento_preparar(text, text, numeric, date, text, text, date, integer) from public, anon;
revoke all on function public.mcp_lancamento_confirmar(uuid) from public, anon;
grant execute on function public._mcp_lancamento_resumo(jsonb) to authenticated;
grant execute on function public.mcp_lancamento_preparar(text, text, numeric, date, text, text, date, integer) to authenticated;
grant execute on function public.mcp_lancamento_confirmar(uuid) to authenticated;

commit;

notify pgrst, 'reload schema';
