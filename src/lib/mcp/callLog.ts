// Registro de cada chamada de ferramenta MCP (tabela mcp_call_log) e limite de
// uso por usuário contado nela. Gravado com o token do usuário (RLS: cada um só
// grava/lê as próprias linhas). Nada sensível vai para o log: só ferramenta,
// cliente, status, duração e os parâmetros (que são só data/mês/ano).
//
// Falha ao registrar = falha da chamada (fail closed): nenhum dado sai sem log.
import type { Db } from "./tools/common";

export const LIMITES = { porMinuto: 30, porDia: 500 } as const;

export type CallStatus = "ok" | "error" | "rate_limited";

export async function checkRateLimit(db: Db, userId: string, now: Date = new Date()) {
  const desde = (ms: number) => new Date(now.getTime() - ms).toISOString();
  const [m, d] = await Promise.all([
    db.from("mcp_call_log").select("id", { count: "exact", head: true }).eq("user_id", userId).gte("created_at", desde(60_000)),
    db.from("mcp_call_log").select("id", { count: "exact", head: true }).eq("user_id", userId).gte("created_at", desde(86_400_000)),
  ]);
  if (m.error || d.error) throw new Error("Falha ao verificar o limite de uso");
  if ((m.count ?? 0) >= LIMITES.porMinuto) return { ok: false as const, motivo: `mais de ${LIMITES.porMinuto} chamadas no último minuto` };
  if ((d.count ?? 0) >= LIMITES.porDia) return { ok: false as const, motivo: `mais de ${LIMITES.porDia} chamadas nas últimas 24 horas` };
  return { ok: true as const };
}

export async function logCall(
  db: Db,
  entry: { userId: string; clientId: string | null; tool: string; params: Record<string, unknown>; status: CallStatus; durationMs: number }
) {
  const { error } = await db.from("mcp_call_log").insert({
    user_id: entry.userId,
    client_id: entry.clientId ? String(entry.clientId).slice(0, 200) : null,
    tool: entry.tool,
    params: entry.params,
    status: entry.status,
    duration_ms: Math.max(0, Math.round(entry.durationMs)),
  });
  if (error) throw new Error("Falha ao registrar a chamada");
}
