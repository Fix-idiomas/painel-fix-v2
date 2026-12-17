-- 2026-12-17 — MCP: lista fechada de funções (passo B — etapa 1 da fundação de segurança)
--
-- Antes: tokens OAuth (claim client_id) podiam fazer GET em QUALQUER tabela que
-- o usuário lê pelo RLS — inclusive colunas de dados pessoais (CPF, e-mail,
-- endereço…) que nenhuma ferramenta usa.
--
-- Agora: o hook db_pre_request do PostgREST só deixa um token OAuth:
--   • GET/HEAD em /rpc/<função> se a função estiver na LISTA DE LEITURA abaixo;
--   • GET/HEAD/POST em /mcp_call_log (limite de uso + registro de chamadas).
-- Todo o resto (tabelas, outras RPCs, /rpc/graphql…) → 42501.
-- Escrita via MCP (futuro) entra numa LISTA DE ESCRITA própria, função a função.
--
-- PRÉ-REQUISITOS (passo A): 20261217_mcp_funcoes_leitura.sql aplicada E o código
-- das ferramentas usando as RPCs mcp_* já em produção. Senão as ferramentas antigas
-- (que liam tabelas) param de funcionar.
--
-- Também: storage (fotos de alunos) fica fechado para leitura por tokens OAuth.
--
-- ROLLBACK: reaplicar public.mcp_somente_leitura() de
-- 20261214_mcp_token_somente_leitura.sql + notify pgrst, 'reload config';
-- e dropar a policy "mcp: oauth sem select".

begin;

-- ---------------------------------------------------------------------------
-- 1) Hook: lista fechada para tokens OAuth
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
  v_claims text := nullif(current_setting('request.jwt.claims', true), '');
  v_method text;
  v_path   text;
begin
  if v_claims is null or nullif(v_claims::jsonb ->> 'client_id', '') is null then
    return;                                   -- sessão do app / anon / service role
  end if;

  v_method := upper(coalesce(current_setting('request.method', true), ''));
  v_path   := coalesce(current_setting('request.path', true), '');

  -- registro de chamadas e limite de uso do MCP (policies próprias da tabela)
  if v_path = '/mcp_call_log' and v_method in ('GET', 'HEAD', 'POST') then
    return;
  end if;

  if v_method in ('GET', 'HEAD') and v_path like '/rpc/%'
     and substr(v_path, 6) = any (c_leitura) then
    return;
  end if;

  raise exception 'Clientes OAuth (MCP) só podem usar as funções aprovadas.'
    using errcode = '42501';
end;
$fn$;

comment on function public.mcp_somente_leitura() is
  'PostgREST db_pre_request: tokens OAuth (claim client_id) só chamam as RPCs da lista fechada (+ mcp_call_log).';

-- ---------------------------------------------------------------------------
-- 2) Storage: token OAuth não lê arquivos (fotos de alunos)
-- ---------------------------------------------------------------------------

drop policy if exists "mcp: oauth sem select" on storage.objects;
create policy "mcp: oauth sem select" on storage.objects
  as restrictive for select to authenticated
  using (coalesce(auth.jwt() ->> 'client_id', '') = '');

commit;

notify pgrst, 'reload config';
