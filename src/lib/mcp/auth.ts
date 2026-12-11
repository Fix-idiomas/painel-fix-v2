// Autenticação do servidor MCP (resource server OAuth).
//
// O token é um access token do Supabase emitido pelo servidor OAuth 2.1 do
// próprio projeto (Supabase Auth). Regras — TODAS precisam passar:
//   1. o token tem `client_id` → veio do fluxo OAuth (a sessão normal do app,
//      ex. cookie do navegador, não serve para entrar no MCP);
//   2. o Supabase confirma o token (auth.getUser) — assinatura, validade e
//      sessão não revogada. (O projeto usa a chave HS256 antiga; o JWKS público
//      está vazio, então a validação local não é possível — TODO fase 2.)
//   3. o usuário está na lista MCP_ALLOWED_USER_IDS (só a conta do dono).
// Qualquer falha → undefined → o withMcpAuth responde 401 com o desafio
// WWW-Authenticate apontando para o Protected Resource Metadata.
import { createClient } from "@supabase/supabase-js";
import type { AuthInfo } from "@modelcontextprotocol/server";

export type GetUser = (_token: string) => Promise<{ id: string } | null>;

export function parseAllowedUserIds(raw: string | undefined): Set<string> {
  return new Set(
    String(raw ?? "")
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter((s) => /^[0-9a-f-]{36}$/.test(s))
  );
}

// Só lê o payload; a confiança vem da confirmação pelo Supabase (passo 2).
export function decodeJwtPayload(token: string): Record<string, unknown> | null {
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  try {
    const json = Buffer.from(parts[1].replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8");
    const obj = JSON.parse(json);
    return obj && typeof obj === "object" ? obj : null;
  } catch {
    return null;
  }
}

function negado(motivo: string, extra: Record<string, unknown> = {}) {
  // Sem token, sem dados pessoais: só o motivo e ids técnicos.
  console.warn("[mcp] acesso negado", { motivo, ...extra });
  return undefined;
}

export function makeVerifyToken(deps: { getUser: GetUser; allowed: () => Set<string> }) {
  return async function verifyToken(_req: Request, bearer?: string): Promise<AuthInfo | undefined> {
    if (!bearer) return undefined; // sem token: 401 normal (início do fluxo OAuth)
    if (bearer.length > 8192) return negado("token_grande_demais");

    const allowed = deps.allowed();
    if (allowed.size === 0) return negado("lista_de_usuarios_vazia");

    const payload = decodeJwtPayload(bearer);
    if (!payload) return negado("token_malformado");
    const clientId = typeof payload.client_id === "string" && payload.client_id ? payload.client_id : null;
    if (!clientId) return negado("token_sem_client_id");

    let user: { id: string } | null = null;
    try {
      user = await deps.getUser(bearer);
    } catch {
      user = null;
    }
    if (!user?.id) return negado("token_invalido", { client: clientId });
    if (!allowed.has(user.id.toLowerCase())) return negado("usuario_nao_autorizado", { user: user.id, client: clientId });

    return {
      token: bearer,
      clientId,
      scopes: [],
      expiresAt: typeof payload.exp === "number" ? payload.exp : undefined,
      extra: { userId: user.id },
    };
  };
}

function supabaseGetUser(): GetUser {
  return async (token) => {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    if (!url || !anon) throw new Error("Supabase não configurado");
    const client = createClient(url, anon, { auth: { persistSession: false, autoRefreshToken: false } });
    const { data, error } = await client.auth.getUser(token);
    if (error || !data?.user) return null;
    return { id: data.user.id };
  };
}

export const verifyToken = makeVerifyToken({
  getUser: supabaseGetUser(),
  allowed: () => parseAllowedUserIds(process.env.MCP_ALLOWED_USER_IDS),
});

// Cliente Supabase com o token do usuário (anon key + Authorization) → RLS vale.
export function userClient(token: string) {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !anon) throw new Error("Supabase não configurado");
  return createClient(url, anon, {
    global: { headers: { Authorization: `Bearer ${token}` } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
}
