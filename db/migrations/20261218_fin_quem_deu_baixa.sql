-- 2026-12-18 — Financeiro: registrar QUEM deu baixa (site, MCP ou lote)
--
-- payments, expense_entries e other_revenues ganham:
--   • paid_by       uuid — usuário que marcou como pago
--   • paid_by_name  text — nome dele no momento (user_claims.user_name_snapshot)
-- Preenchidos por TRIGGER (não pelo app): vale para qualquer caminho de baixa
-- (tela, baixa em lote, confirmação de pedido do MCP). Não dá para forjar:
--   • virou pago (ou mudou a data do pagamento) → quem está logado (auth.uid());
--   • saiu de pago (reaberto/cancelado)        → limpa;
--   • qualquer outra alteração                  → mantém o valor anterior,
--     ignorando o que vier no UPDATE.
-- Sem usuário (cron/service role) → paid_by nulo e nome "sistema".
--
-- Histórico: fin_status_log guarda cada mudança de status (pago, reaberto,
-- cancelado…) com quem e quando. Só o trigger grava (SECURITY DEFINER); usuários
-- com leitura do financeiro consultam. Sem update/delete.
--
-- Backfill: baixas feitas pelo MCP (mcp_audit_log) ganham o paid_by; as antigas
-- ficam sem (não há como saber quem foi).
--
-- ROLLBACK: drop trigger trg_fin_quem_deu_baixa / trg_fin_status_log nas 3
-- tabelas; drop function fin_quem_deu_baixa(), fin_status_log_registra();
-- (colunas e tabela podem ficar).

begin;

-- ---------------------------------------------------------------------------
-- 1) Colunas
-- ---------------------------------------------------------------------------

alter table public.payments        add column if not exists paid_by uuid, add column if not exists paid_by_name text;
alter table public.expense_entries add column if not exists paid_by uuid, add column if not exists paid_by_name text;
alter table public.other_revenues  add column if not exists paid_by uuid, add column if not exists paid_by_name text;

-- ---------------------------------------------------------------------------
-- 2) Backfill a partir da auditoria do MCP (antes de ligar o trigger)
-- ---------------------------------------------------------------------------

update public.payments p
   set paid_by = a.user_id,
       paid_by_name = coalesce(uc.user_name_snapshot, uc.user_email_snapshot)
  from public.mcp_audit_log a
  left join public.user_claims uc on uc.user_id = a.user_id and uc.tenant_id = a.tenant_id
 where a.tabela = 'payments' and a.registro_id = p.id and a.acao = 'baixa_mensalidade'
   and p.status = 'paid' and p.paid_by is null;

update public.expense_entries e
   set paid_by = a.user_id,
       paid_by_name = coalesce(uc.user_name_snapshot, uc.user_email_snapshot)
  from public.mcp_audit_log a
  left join public.user_claims uc on uc.user_id = a.user_id and uc.tenant_id = a.tenant_id
 where a.tabela = 'expense_entries' and a.registro_id = e.id and a.acao in ('baixa_gasto', 'novo_gasto')
   and e.status = 'paid' and e.paid_by is null;

update public.other_revenues r
   set paid_by = a.user_id,
       paid_by_name = coalesce(uc.user_name_snapshot, uc.user_email_snapshot)
  from public.mcp_audit_log a
  left join public.user_claims uc on uc.user_id = a.user_id and uc.tenant_id = a.tenant_id
 where a.tabela = 'other_revenues' and a.registro_id = r.id and a.acao in ('baixa_outra_receita', 'novo_outra_receita')
   and r.status = 'paid' and r.paid_by is null;

-- ---------------------------------------------------------------------------
-- 3) Trigger: quem deu baixa
-- ---------------------------------------------------------------------------

-- SECURITY DEFINER só para ler o nome em user_claims (o usuário pode não ter
-- leitura de outras linhas de claims). Não grava nada além de NEW.
create or replace function public.fin_quem_deu_baixa()
returns trigger
language plpgsql
security definer
set search_path = public
as $fn$
declare
  v_uid  uuid := auth.uid();
  v_nome text;
begin
  if NEW.status = 'paid'
     and (TG_OP = 'INSERT'
          or OLD.status is distinct from 'paid'
          or NEW.paid_at is distinct from OLD.paid_at) then
    if v_uid is null then
      NEW.paid_by := null;
      NEW.paid_by_name := 'sistema';
    else
      select coalesce(uc.user_name_snapshot, uc.user_email_snapshot) into v_nome
        from user_claims uc
       where uc.user_id = v_uid and uc.tenant_id = NEW.tenant_id
       limit 1;
      NEW.paid_by := v_uid;
      NEW.paid_by_name := coalesce(v_nome, 'usuário');
    end if;
  elsif NEW.status is distinct from 'paid' then
    NEW.paid_by := null;
    NEW.paid_by_name := null;
  else
    -- continua pago, sem mudar a data: não deixa reescrever quem deu baixa
    NEW.paid_by := OLD.paid_by;
    NEW.paid_by_name := OLD.paid_by_name;
  end if;
  return NEW;
end;
$fn$;

revoke all on function public.fin_quem_deu_baixa() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 4) Histórico de status
-- ---------------------------------------------------------------------------

create table if not exists public.fin_status_log (
  id          bigint generated always as identity primary key,
  tenant_id   uuid not null,
  tabela      text not null,
  registro_id uuid not null,
  de_status   text,
  para_status text not null,
  paid_at     timestamptz,
  amount      numeric,
  user_id     uuid,
  user_name   text,
  created_at  timestamptz not null default now()
);
create index if not exists fin_status_log_registro_idx on public.fin_status_log (registro_id, created_at desc);
create index if not exists fin_status_log_tenant_idx on public.fin_status_log (tenant_id, created_at desc);

alter table public.fin_status_log enable row level security;
revoke all on public.fin_status_log from public, anon, authenticated;
grant select on public.fin_status_log to authenticated;

drop policy if exists fin_status_log_select on public.fin_status_log;
create policy fin_status_log_select on public.fin_status_log
  for select to authenticated
  using (tenant_id = public.current_tenant_id() and public.is_admin_or_finance_read(tenant_id));

create or replace function public.fin_status_log_registra()
returns trigger
language plpgsql
security definer
set search_path = public
as $fn$
declare
  v_uid  uuid := auth.uid();
  v_nome text;
begin
  if TG_OP = 'UPDATE' and NEW.status is not distinct from OLD.status
     and NEW.paid_at is not distinct from OLD.paid_at then
    return NEW;
  end if;
  if TG_OP = 'INSERT' and NEW.status = 'pending' then
    return NEW;                       -- lançamento novo pendente não é mudança de status
  end if;

  if v_uid is not null then
    select coalesce(uc.user_name_snapshot, uc.user_email_snapshot) into v_nome
      from user_claims uc where uc.user_id = v_uid and uc.tenant_id = NEW.tenant_id limit 1;
  end if;

  insert into fin_status_log (tenant_id, tabela, registro_id, de_status, para_status, paid_at, amount, user_id, user_name)
  values (NEW.tenant_id, TG_TABLE_NAME, NEW.id,
          case when TG_OP = 'UPDATE' then OLD.status end, NEW.status, NEW.paid_at, NEW.amount,
          v_uid, case when v_uid is null then 'sistema' else coalesce(v_nome, 'usuário') end);
  return NEW;
end;
$fn$;

revoke all on function public.fin_status_log_registra() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 5) Liga os triggers nas 3 tabelas
-- ---------------------------------------------------------------------------

do $tg$
declare
  t text;
begin
  foreach t in array array['payments', 'expense_entries', 'other_revenues'] loop
    execute format('drop trigger if exists trg_fin_quem_deu_baixa on public.%I', t);
    execute format('create trigger trg_fin_quem_deu_baixa before insert or update on public.%I
                      for each row execute function public.fin_quem_deu_baixa()', t);
    execute format('drop trigger if exists trg_fin_status_log on public.%I', t);
    execute format('create trigger trg_fin_status_log after insert or update on public.%I
                      for each row execute function public.fin_status_log_registra()', t);
  end loop;
end
$tg$;

commit;
