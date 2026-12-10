// src/contexts/SessionContext.jsx
"use client";

import { createContext, useContext, useEffect, useMemo, useState } from "react";
import { supabase } from "@/lib/supabaseClient"; // <- usa o seu client anon
import { displayNameOf } from "@/lib/displayName";

const STORAGE_KEY = "pf.session.ui"; // só prefs de UI; nada de perms/role "falsos"

const FULL_PERMS = {
  finance: { read: true, write: true },
  classes: { read: true, write: true },
};

// ---- Normalização a partir do DB (não inventa role/perms)
function fromDbToSession({ user, tenantId, claim, isOwner, teacherId, tenantName }) {
  const role = isOwner ? "owner" : (claim?.role ?? "member");
  const perms = role === "owner" || role === "admin"
    ? FULL_PERMS
    : {
        finance: {
          read: !!claim?.perms?.finance?.read,
          write: !!claim?.perms?.finance?.write,
        },
        classes: {
          read: !!claim?.perms?.classes?.read,
          write: !!claim?.perms?.classes?.write,
        },
      };

  return {
    userId: user?.id ?? null,
    name: displayNameOf(user, claim),
    role, // "owner" | "admin" | "member"
    teacherId: teacherId ?? null,
    tenantId: tenantId ?? null,
    tenantName: tenantName ?? null,
    perms,
  };
}

// ---------- Defaults (usados só até o DB responder) ----------
const DEFAULT_SESSION = {
  userId: null,
  role: "member",
  teacherId: null,
  name: "Usuário",
  tenantId: null,
  tenantName: null,
  perms: { finance: { read: false, write: false }, classes: { read: false, write: false } },
};

// ---------- Role presets (dev only) ----------
const ROLE_PRESETS = {
  owner:  { role: "owner"  },
  admin:  { role: "admin"  },
  member: { role: "member" },
};

// Hidrata a sessão a partir do DB (fonte da verdade). Reutilizada no mount e
// em mudanças de autenticação. Retorna a sessão normalizada ou null (sem usuário).
async function hydrateFromDb() {
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return null;

  // tenant atual (sempre do DB)
  const { data: tenantId } = await supabase.rpc("current_tenant_id");

  // claim do usuário no tenant
  let claim = null;
  if (tenantId) {
    const { data: c } = await supabase
      .from("user_claims")
      .select("tenant_id, user_id, role, perms, user_email_snapshot, user_name_snapshot")
      .eq("user_id", user.id)
      .eq("tenant_id", tenantId)
      .maybeSingle();
    claim = c ?? null;
  }

  // opcional: teacherId
  let teacherId = null;
  try {
    const { data: tid } = await supabase.rpc("current_teacher_id");
    teacherId = tid ?? null;
  } catch { /* ignore */ }

  // opcional: owner (RPC correta — NÃO usar is_admin_or_owner, que elevaria admin a owner)
  let isOwner = false;
  try {
    const { data: ownerOk } = await supabase.rpc("is_owner_current_tenant");
    isOwner = ownerOk === true;
  } catch { /* ignore */ }

  // Nome da escola (auditoria A8): marca configurada (tenant_settings.brand_name)
  // ou, sem marca, o nome cadastrado do tenant. Antes vinha fixo "Fix Idiomas"
  // para todas as escolas (aparecia no corpo e no assunto dos lembretes).
  const tenantName = tenantId ? await loadTenantName(tenantId) : null;

  return fromDbToSession({ user, tenantId, claim, isOwner, teacherId, tenantName });
}

async function loadTenantName(tenantId) {
  try {
    const { data: s } = await supabase
      .from("tenant_settings")
      .select("brand_name")
      .eq("tenant_id", tenantId)
      .maybeSingle();
    const brand = String(s?.brand_name ?? "").trim();
    if (brand) return brand;

    const { data: t } = await supabase
      .from("tenants")
      .select("name")
      .eq("id", tenantId)
      .maybeSingle();
    return String(t?.name ?? "").trim() || null;
  } catch {
    return null;
  }
}

const SessionContext = createContext(null);

export function SessionProvider({ children }) {
  const [session, setSession] = useState(null);
  const [ready, setReady] = useState(false);

  // 1) Sessão padrão até o DB responder. O tenantName que ficava salvo no
  //    navegador ("Fix Idiomas" para todos, ou o de outra conta) não é mais
  //    usado — o nome vem do DB (A8); limpamos a chave antiga.
  useEffect(() => {
    setSession((prev) => prev ?? { ...DEFAULT_SESSION });
    try { localStorage.removeItem(STORAGE_KEY); } catch { /* noop */ }
  }, []);

  // 2) Carrega usuário + tenant + claim do DB (fonte da verdade) no mount E a
  //    cada mudança de autenticação (login/logout/refresh de token).
  useEffect(() => {
    let active = true;
    let firstLoad = true;

    async function refresh() {
      // Só bloqueia a UI ("Preparando sessão…") na hidratação INICIAL; nas
      // re-hidratações (token refresh) mantém a sessão atual visível e usável.
      if (firstLoad) setReady(false);
      try {
        const next = await hydrateFromDb();
        if (active) setSession(next);
      } finally {
        if (active) { setReady(true); firstLoad = false; }
      }
    }

    refresh(); // hidratação inicial

    // INITIAL_SESSION é ignorado para não duplicar a hidratação do mount.
    // IMPORTANTE: adiar o refresh() para fora do callback. hydrateFromDb chama
    // supabase.auth.getUser(), que disputa o lock do token; chamá-lo DENTRO do
    // onAuthStateChange causa deadlock no TOKEN_REFRESHED (sessão trava em
    // "Preparando sessão…"). setTimeout(0) libera o lock antes de hidratar.
    const { data: sub } = supabase.auth.onAuthStateChange((event) => {
      if (event === "INITIAL_SESSION") return;
      setTimeout(() => { if (active) refresh(); }, 0);
    });

    return () => {
      active = false;
      sub.subscription?.unsubscribe();
    };
  }, []);

  const value = useMemo(() => {
    const s = session ?? DEFAULT_SESSION;

    // helpers calculados a partir da sessão já normalizada pelo DB
    const isOwner = s.role === "owner";
    const isAdmin = s.role === "owner" || s.role === "admin";
    const perms = s.perms ?? {};

    return {
      session: s,
      ready,
      setSession,

      isOwner,
      isAdmin,
      perms,

      // Dev only: trocar "rótulo" de role para testes locais, sem afetar DB
      switchRole(next) {
        if (process.env.NODE_ENV === "production") return; // no-op em prod
        const patch = ROLE_PRESETS[next] ?? ROLE_PRESETS.admin;
        setSession((prev) => ({ ...(prev ?? DEFAULT_SESSION), ...patch }));
      },

      // Troca de tenant (apenas label). O tenant *real* é do DB (current_tenant_id)
      switchTenant(nextTenant) {
        if (!nextTenant) return;
        setSession((prev) => {
          const base = prev ?? DEFAULT_SESSION;
          if (typeof nextTenant === "string") {
            return { ...base, tenantName: base.tenantName }; // id real vem do DB
          }
          return {
            ...base,
            tenantName: nextTenant.tenantName ?? base.tenantName,
          };
        });
      },

      resetSession() {
        setSession({ ...DEFAULT_SESSION });
      },
    };
  }, [session, ready]);

  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession() {
  const ctx = useContext(SessionContext);
  if (!ctx) throw new Error("useSession must be used within SessionProvider");
  return ctx;
}
