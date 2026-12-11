-- Servidor MCP (fase 1, somente leitura): registro de cada chamada de ferramenta.
--
-- Gravado pela rota /api/mcp com o TOKEN DO PRÓPRIO USUÁRIO (anon key + RLS),
-- nunca com a service role. Não guarda dados sensíveis: só ferramenta, cliente
-- OAuth (client_id), status, duração e os parâmetros (data/mês/ano).
-- Também serve de base para o limite de uso por usuário (contagem por janela).
--
-- Regras (RLS):
--   - insert: só a própria linha (user_id = auth.uid()) e só com token OAuth
--     (claim client_id presente) — a sessão normal do app não grava aqui;
--   - select: só as próprias linhas (necessário para contar o limite de uso);
--   - sem update/delete para ninguém fora do servidor (o log é só de acréscimo).
--
-- Idempotente.

create table if not exists public.mcp_call_log (
  id          uuid primary key default gen_random_uuid(),
  created_at  timestamptz not null default now(),
  user_id     uuid not null default auth.uid(),
  tenant_id   uuid default public.current_tenant_id(),
  client_id   text,
  tool        text not null check (char_length(tool) <= 64),
  params      jsonb not null default '{}'::jsonb,
  status      text not null check (status in ('ok', 'error', 'rate_limited')),
  duration_ms integer check (duration_ms >= 0)
);

create index if not exists mcp_call_log_user_created_idx
  on public.mcp_call_log (user_id, created_at desc);

alter table public.mcp_call_log enable row level security;

revoke all on table public.mcp_call_log from anon, authenticated;
grant select, insert on table public.mcp_call_log to authenticated;

drop policy if exists mcp_call_log_insert_own on public.mcp_call_log;
create policy mcp_call_log_insert_own on public.mcp_call_log
  for insert to authenticated
  with check (
    user_id = auth.uid()
    and coalesce(auth.jwt() ->> 'client_id', '') <> ''
  );

drop policy if exists mcp_call_log_select_own on public.mcp_call_log;
create policy mcp_call_log_select_own on public.mcp_call_log
  for select to authenticated
  using (user_id = auth.uid());

-- ROLLBACK:
--   drop table if exists public.mcp_call_log;
