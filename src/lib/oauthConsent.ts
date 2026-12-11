// Utilidades puras da tela de consentimento OAuth (/oauth/consent).

// Só segue para http(s). Bloqueia javascript:, data:, etc.
export function safeRedirectUrl(raw: unknown): string | null {
  if (typeof raw !== "string" || !raw) return null;
  try {
    const u = new URL(raw);
    if (u.protocol !== "https:" && u.protocol !== "http:") return null;
    // http só para desenvolvimento local (ex.: MCP Inspector, Claude Code)
    if (u.protocol === "http:" && !["localhost", "127.0.0.1", "[::1]"].includes(u.hostname)) return null;
    return u.toString();
  } catch {
    return null;
  }
}

export function hostOf(raw: unknown): string {
  try {
    return new URL(String(raw)).host || String(raw ?? "");
  } catch {
    return String(raw ?? "");
  }
}

const SCOPE_PT: Record<string, string> = {
  openid: "identificação",
  email: "e-mail",
  profile: "nome",
  phone: "telefone",
};

export function describeScopes(scope: unknown): string[] {
  return String(scope ?? "")
    .split(/\s+/)
    .filter(Boolean)
    .map((s) => SCOPE_PT[s] ?? s);
}
