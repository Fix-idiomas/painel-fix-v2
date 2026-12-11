// Servidor MCP (Model Context Protocol) — transporte Streamable HTTP.
// URL: https://fixdash.com.br/api/mcp
//
// Fase 1: SOMENTE LEITURA (ver src/lib/mcp/registry.ts e docs/MCP.md).
// Ordem: limite por IP → autenticação OAuth obrigatória (withMcpAuth +
// verifyToken) → ferramenta (limite por usuário, RLS, log).
import { createMcpHandler, withMcpAuth } from "mcp-handler";
import { registerTools } from "@/lib/mcp/server";
import { verifyToken } from "@/lib/mcp/auth";
import { clientIp, ipAllowed } from "@/lib/mcp/ipRateLimit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

const MCP_RESOURCE_METADATA_PATH = "/.well-known/oauth-protected-resource/api/mcp";

const mcp = createMcpHandler((server) => registerTools(server), {
  serverInfo: { name: "painel-fix", version: "1.0.0" },
});

const autenticado = withMcpAuth(mcp, verifyToken, {
  required: true,
  resourceMetadataPath: MCP_RESOURCE_METADATA_PATH,
});

async function handler(req: Request): Promise<Response> {
  if (!ipAllowed(clientIp(req))) {
    return new Response(JSON.stringify({ error: "rate_limited", error_description: "Muitas requisições. Tente em instantes." }), {
      status: 429,
      headers: { "Content-Type": "application/json", "Retry-After": "60" },
    });
  }
  return autenticado(req);
}

export { handler as GET, handler as POST, handler as DELETE };
