"use client";

// Tela de consentimento do servidor OAuth 2.1 do Supabase Auth (MCP).
//
// O Supabase redireciona para cá com ?authorization_id=… quando um cliente
// (claude.ai, ChatGPT, Inspector…) pede acesso. Sem sessão, o middleware manda
// para /login?next=/oauth/consent?authorization_id=… e o login volta para cá.
//
// Segurança:
//  - nada é aprovado sozinho: o usuário vê quem pede, para onde volta e o que
//    será acessado, e clica em Autorizar ou Negar;
//  - o redirecionamento final só segue para http(s) (bloqueia javascript: etc.);
//  - quem pode de fato usar o MCP é decidido no servidor (MCP_ALLOWED_USER_IDS):
//    autorizar aqui com outra conta gera um token que o /api/mcp recusa.
import { Suspense, useEffect, useState } from "react";
import InatividadeGuard from "@/components/InatividadeGuard";
import { useSearchParams } from "next/navigation";
import { supabase } from "@/lib/supabaseClient";
import { safeRedirectUrl, hostOf, describeScopes } from "@/lib/oauthConsent";

function ConsentInner() {
  const searchParams = useSearchParams();
  const authorizationId = (searchParams?.get("authorization_id") || "").trim();

  const [state, setState] = useState({ status: "loading", details: null, error: "" });
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    async function load() {
      if (!authorizationId || authorizationId.length > 200) {
        setState({ status: "error", details: null, error: "Pedido de autorização inválido ou incompleto." });
        return;
      }
      const { data, error } = await supabase.auth.oauth.getAuthorizationDetails(authorizationId);
      if (!alive) return;
      if (error || !data) {
        setState({
          status: "error",
          details: null,
          error: "Não foi possível carregar o pedido de autorização. Ele pode ter expirado — tente conectar de novo pelo aplicativo.",
        });
        return;
      }
      // Já autorizado antes para os mesmos acessos: o Supabase devolve o retorno direto.
      if (!("authorization_id" in data)) {
        const dest = safeRedirectUrl(data.redirect_url);
        if (dest) {
          window.location.assign(dest);
          return;
        }
        setState({ status: "error", details: null, error: "Endereço de retorno inválido." });
        return;
      }
      setState({ status: "ready", details: data, error: "" });
    }
    load();
    return () => {
      alive = false;
    };
  }, [authorizationId]);

  async function decide(approve) {
    if (busy) return;
    setBusy(true);
    const fn = approve ? supabase.auth.oauth.approveAuthorization : supabase.auth.oauth.denyAuthorization;
    const { data, error } = await fn.call(supabase.auth.oauth, authorizationId, { skipBrowserRedirect: true });
    const dest = safeRedirectUrl(data?.redirect_url);
    if (error || !dest) {
      setBusy(false);
      setState((s) => ({ ...s, status: "error", error: "Não foi possível concluir. Tente conectar de novo pelo aplicativo." }));
      return;
    }
    window.location.assign(dest);
  }

  async function trocarConta() {
    await supabase.auth.signOut();
    const next = `/oauth/consent?authorization_id=${encodeURIComponent(authorizationId)}`;
    window.location.assign(`/login?next=${encodeURIComponent(next)}`);
  }

  const d = state.details;
  const scopes = d ? describeScopes(d.scope) : [];

  return (
    <div className="min-h-screen bg-slate-50 flex items-center justify-center px-4 py-10">
      <div className="w-full max-w-md bg-white border border-slate-200 rounded-2xl shadow-sm p-6">
        <p className="text-xs font-semibold tracking-wide text-slate-500 uppercase">Painel Fix</p>

        {state.status === "loading" && <p className="mt-4 text-slate-600">Carregando pedido de autorização…</p>}

        {state.status === "error" && (
          <>
            <h1 className="mt-2 text-xl font-semibold text-slate-900">Não foi possível autorizar</h1>
            <p className="mt-3 text-slate-600">{state.error}</p>
          </>
        )}

        {state.status === "ready" && d && (
          <>
            <h1 className="mt-2 text-xl font-semibold text-slate-900">
              Autorizar <span className="text-[#8b1d2c]">{d.client?.name || "aplicativo"}</span>?
            </h1>
            <p className="mt-3 text-slate-600">
              Este aplicativo quer acesso <strong>somente leitura</strong> aos dados financeiros da sua escola (contas
              do dia, resumo do mês, mensalidades e alunos ativos), em seu nome.
            </p>

            <dl className="mt-5 space-y-3 text-sm">
              <div>
                <dt className="text-slate-500">Conta</dt>
                <dd className="text-slate-900">{d.user?.email}</dd>
              </div>
              <div>
                <dt className="text-slate-500">Depois de autorizar, volta para</dt>
                <dd className="text-slate-900 break-all">{hostOf(d.redirect_uri)}</dd>
              </div>
              {scopes.length > 0 && (
                <div>
                  <dt className="text-slate-500">Informações da conta compartilhadas</dt>
                  <dd className="text-slate-900">{scopes.join(", ")}</dd>
                </div>
              )}
            </dl>

            <p className="mt-5 text-xs text-slate-500">
              Só autorize se foi você quem pediu a conexão agora. Você pode revogar o acesso a qualquer momento.
            </p>

            <div className="mt-6 flex gap-3">
              <button
                type="button"
                onClick={() => decide(false)}
                disabled={busy}
                className="flex-1 border border-slate-300 rounded-lg px-4 py-2 text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              >
                Negar
              </button>
              <button
                type="button"
                onClick={() => decide(true)}
                disabled={busy}
                className="flex-1 rounded-lg px-4 py-2 text-white bg-[#8b1d2c] hover:opacity-90 disabled:opacity-50"
              >
                {busy ? "Aguarde…" : "Autorizar"}
              </button>
            </div>

            <button type="button" onClick={trocarConta} disabled={busy} className="mt-4 text-sm text-slate-500 underline">
              Não é você? Entrar com outra conta
            </button>
          </>
        )}
      </div>
    </div>
  );
}

export default function OAuthConsentPage() {
  return (
    <InatividadeGuard>
    <Suspense fallback={null}>
      <ConsentInner />
    </Suspense>
    </InatividadeGuard>
  );
}
