-- 2026-12-17 — MCP: tira mcp_baixa_mensalidades_confirmar da lista de escrita
--
-- No primeiro teste real, a IA chamou "confirmar" 3 s depois de "preparar", sem
-- perguntar ao usuário. A confirmação precisa vir de fora da IA (sessão do site);
-- até isso existir, o token do MCP NÃO pode confirmar. "preparar" continua
-- liberado (não altera mensalidades).
--
-- ROLLBACK: reaplicar mcp_somente_leitura() de 20261217_mcp_baixa_mensalidades.sql.

begin;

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
    'mcp_baixa_mensalidades_preparar'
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
