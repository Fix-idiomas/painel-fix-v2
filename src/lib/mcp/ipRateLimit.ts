// Limite básico por IP na rota /api/mcp, ANTES da autenticação (protege contra
// rajadas de requisições sem token). Em memória, por instância serverless —
// é "melhor esforço". O limite firme por usuário fica no mcp_call_log.
// Próxima fase: regra de rate limit no Firewall da Vercel.

const JANELA_MS = 60_000;
export const MAX_POR_IP = 120; // initialize + list + calls de um uso normal cabem folgado

const hits = new Map<string, number[]>();

export function clientIp(req: Request): string {
  const xff = req.headers.get("x-forwarded-for");
  if (xff) return xff.split(",")[0].trim().slice(0, 64);
  return (req.headers.get("x-real-ip") ?? "desconhecido").slice(0, 64);
}

export function ipAllowed(ip: string, now: number = Date.now()): boolean {
  const desde = now - JANELA_MS;
  const arr = (hits.get(ip) ?? []).filter((t) => t > desde);
  if (arr.length >= MAX_POR_IP) {
    hits.set(ip, arr);
    return false;
  }
  arr.push(now);
  hits.set(ip, arr);
  // limpeza ocasional para o mapa não crescer sem limite
  if (hits.size > 5000) {
    for (const [k, v] of hits) if (!v.some((t) => t > desde)) hits.delete(k);
  }
  return true;
}

export function _resetIpLimiter() {
  hits.clear();
}
