-- 20261214_mcp_token_somente_leitura.sql
--
-- Torna os tokens OAuth (clientes MCP: Claude, ChatGPT, Inspector...) SOMENTE
-- LEITURA no próprio banco — e não só no código do MCP.
--
-- Como distinguimos: tokens emitidos pelo servidor OAuth do Supabase carregam a
-- claim `client_id`; a sessão normal do app (login no painel) NÃO carrega.
--
-- 1) API de dados (PostgREST): função de pré-requisição (`db_pre_request`) que
--    roda antes de TODA requisição REST. Para tokens com `client_id`, só deixa
--    passar GET/HEAD (leitura; RPC via GET roda em transação READ ONLY) e o
--    INSERT do registro de chamadas (POST /mcp_call_log). Qualquer outro método
--    (POST/PATCH/PUT/DELETE, inclusive POST /rpc/...) recebe 403 (42501).
--    Sessão do app, anon e service role: passam direto, sem custo extra.
--
-- 2) Storage: policies RESTRICTIVE em storage.objects impedindo o token MCP de
--    enviar/alterar/apagar arquivos.
--
-- ⚠️ A função roda em toda requisição REST do app: precisa ser mínima e nunca
--    falhar para quem não é cliente OAuth.
--
-- DESFAZER (emergência):
--   alter role authenticator reset pgrst.db_pre_request;
--   notify pgrst, 'reload config';
--
-- Idempotente.

begin;

create or replace function public.mcp_somente_leitura()
returns void
language plpgsql
stable
set search_path = ''
as $fn$
declare
  v_claims text := nullif(current_setting('request.jwt.claims', true), '');
  v_client text;
  v_method text;
begin
  if v_claims is null then
    return;
  end if;

  v_client := nullif(v_claims::jsonb ->> 'client_id', '');
  if v_client is null then
    return;                                   -- sessão do app / anon / service role
  end if;

  v_method := upper(coalesce(current_setting('request.method', true), ''));
  if v_method in ('GET', 'HEAD') then
    return;                                   -- leitura
  end if;

  if v_method = 'POST' and current_setting('request.path', true) = '/mcp_call_log' then
    return;                                   -- registro de chamadas do MCP (policy própria)
  end if;

  raise exception 'Clientes OAuth (MCP) têm acesso somente leitura.'
    using errcode = '42501';
end;
$fn$;

comment on function public.mcp_somente_leitura() is
  'PostgREST db_pre_request: tokens OAuth (claim client_id) só leem; exceção: INSERT em mcp_call_log.';

revoke all on function public.mcp_somente_leitura() from public;
grant execute on function public.mcp_somente_leitura() to anon, authenticated, service_role;

alter role authenticator set pgrst.db_pre_request = 'public.mcp_somente_leitura';

-- Storage: nada de upload/alteração/remoção com token OAuth.
drop policy if exists "mcp: oauth sem insert" on storage.objects;
create policy "mcp: oauth sem insert" on storage.objects
  as restrictive for insert to authenticated
  with check (coalesce(auth.jwt() ->> 'client_id', '') = '');

drop policy if exists "mcp: oauth sem update" on storage.objects;
create policy "mcp: oauth sem update" on storage.objects
  as restrictive for update to authenticated
  using (coalesce(auth.jwt() ->> 'client_id', '') = '')
  with check (coalesce(auth.jwt() ->> 'client_id', '') = '');

drop policy if exists "mcp: oauth sem delete" on storage.objects;
create policy "mcp: oauth sem delete" on storage.objects
  as restrictive for delete to authenticated
  using (coalesce(auth.jwt() ->> 'client_id', '') = '');

commit;

notify pgrst, 'reload config';
