-- 20261214_fechar_funcoes_expostas.sql
--
-- Revisão de segurança da API (2026-12-14). Funções SECURITY DEFINER rodam com
-- o privilégio do dono (ignoram RLS) e estavam executáveis por `anon` (chave
-- pública do site) e `authenticated`. Confirmado com teste revertido: sem login
-- era possível listar todos os tenants e criar mensalidades/pagadores/receitas
-- em QUALQUER escola.
--
-- 1) REVOKE EXECUTE das funções de teste/debug e das sem uso no app, policies
--    ou cron (não apaga nada: desfazer = GRANT EXECUTE ... TO authenticated).
-- 2) ensure_other_revenues_for_month(p_ym) — usada pelo app — passa a exigir
--    permissão de escrita no financeiro e assinatura com escrita liberada;
--    a lógica fica só na versão (p_tenant, p_ym), usada pelo cron com service role.
-- 3) Remove TRUNCATE/TRIGGER/REFERENCES de anon/authenticated nas tabelas.
--
-- Idempotente.

begin;

-- 1) Funções de teste/debug e sem uso -----------------------------------------
do $do$
declare
  f text;
begin
  foreach f in array array[
    -- teste/debug: forjam claims ou vazam dados entre tenants
    'public.debug_sessions_counts()',
    'public.rls_set_claims_and_insert_payer(text, uuid)',
    'public.rls_set_claims_and_count_payers(text, uuid)',
    'public.rls_read_payers_snapshot(text, uuid)',
    'public.rls_read_other_revenues_snapshot(text, uuid)',
    'public.rls_insert_other_revenue_admin(uuid)',
    'public.rls_read_payers_snapshot_acl(boolean, boolean, boolean, uuid)',
    'public.rls_try_insert_payer_acl(boolean, boolean, boolean, uuid)',
    -- privilegiadas sem uso (algumas sem checagem de permissão ou quebradas)
    'public.generate_student_monthly_fees(text, uuid)',
    'public._ensure_teacher_user_uuid(uuid, uuid)',
    'public.generate_other_revenues_from_templates()',
    'public.generate_other_revenues(date)',
    'public.preview_generate_other_revenues(date)',
    'public.start_trial_subscription(text)',
    'public.subscription_state()',
    'public.can_finance_read()',
    'public.can_finance_write()',
    'public.can_registry_write()'
  ]
  loop
    if to_regprocedure(f) is not null then
      execute format('revoke execute on function %s from public, anon, authenticated', f);
    end if;
  end loop;
end
$do$;

-- 2) ensure_other_revenues_for_month(p_ym): checa permissão e assinatura --------
alter function public.ensure_other_revenues_for_month(uuid, text) set search_path = public;
revoke execute on function public.ensure_other_revenues_for_month(uuid, text) from public, anon, authenticated;

create or replace function public.ensure_other_revenues_for_month(p_ym text)
returns json
language plpgsql
security definer
set search_path = public
as $fn$
declare
  v_tenant uuid := public.current_tenant_id();
begin
  if v_tenant is null or not public.is_admin_or_finance_write(v_tenant) then
    raise exception 'access denied' using errcode = '42501';
  end if;
  if not public.tenant_can_write() then
    raise exception 'Assinatura sem permissão de escrita.' using errcode = '42501';
  end if;
  return public.ensure_other_revenues_for_month(v_tenant, p_ym);
end;
$fn$;

revoke execute on function public.ensure_other_revenues_for_month(text) from public, anon;
grant execute on function public.ensure_other_revenues_for_month(text) to authenticated;

-- 3) Privilégios de tabela que a API não precisa --------------------------------
revoke truncate, trigger, references on all tables in schema public from anon, authenticated;

commit;
