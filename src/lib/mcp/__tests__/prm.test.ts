import { describe, it, expect, beforeAll } from "vitest";

describe("Protected Resource Metadata (/.well-known/oauth-protected-resource/api/mcp)", () => {
  beforeAll(() => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://exemplo.supabase.co";
  });

  it("anuncia o recurso, o servidor de autorização e só os escopos sem openid", async () => {
    const { GET } = await import("@/app/.well-known/oauth-protected-resource/[[...rest]]/route");
    const res = await GET(new Request("https://fixdash.com.br/.well-known/oauth-protected-resource/api/mcp"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({
      resource: "https://fixdash.com.br/api/mcp",
      authorization_servers: ["https://exemplo.supabase.co/auth/v1"],
      scopes_supported: ["email", "offline_access"],
    });
    // openid exigiria ID token assinado com chave assimétrica (projeto usa HS256)
    expect(body.scopes_supported).not.toContain("openid");
  });
});
