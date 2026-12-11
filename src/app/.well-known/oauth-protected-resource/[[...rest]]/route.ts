// Protected Resource Metadata (RFC 9728) do servidor MCP.
// Atende /.well-known/oauth-protected-resource e
// /.well-known/oauth-protected-resource/api/mcp (forma com sufixo de caminho).
// Diz aos clientes MCP (claude.ai, ChatGPT…) qual é o recurso e onde fazer o
// login: o servidor OAuth 2.1 do Supabase Auth deste projeto.
import { generateProtectedResourceMetadata, getPublicOrigin, metadataCorsOptionsRequestHandler } from "mcp-handler";
import { MCP_SCOPES_SUPPORTED } from "@/lib/mcp/scopes";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function handler(req: Request): Response {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  if (!supabaseUrl) {
    return new Response(JSON.stringify({ error: "server_misconfigured" }), {
      status: 500,
      headers: { "Content-Type": "application/json" },
    });
  }
  const metadata = generateProtectedResourceMetadata({
    authServerUrls: [`${supabaseUrl.replace(/\/$/, "")}/auth/v1`],
    resourceUrl: `${getPublicOrigin(req)}/api/mcp`,
    additionalMetadata: { scopes_supported: [...MCP_SCOPES_SUPPORTED] },
  });
  return new Response(JSON.stringify(metadata), {
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "max-age=300",
      "Access-Control-Allow-Origin": "*",
    },
  });
}

const options = metadataCorsOptionsRequestHandler();

export { handler as GET, options as OPTIONS };
