import { describe, it, expect } from "vitest";
import { safeRedirectUrl, hostOf, describeScopes } from "@/lib/oauthConsent";

describe("safeRedirectUrl", () => {
  it("aceita https e http só em localhost", () => {
    expect(safeRedirectUrl("https://claude.ai/api/mcp/auth_callback?code=x&state=y")).toBe(
      "https://claude.ai/api/mcp/auth_callback?code=x&state=y"
    );
    expect(safeRedirectUrl("http://localhost:6274/oauth/callback?code=x")).toBe("http://localhost:6274/oauth/callback?code=x");
    expect(safeRedirectUrl("http://127.0.0.1:3118/callback")).toBe("http://127.0.0.1:3118/callback");
  });

  it("recusa javascript:, data:, http fora de localhost e lixo", () => {
    expect(safeRedirectUrl("javascript:alert(1)")).toBeNull();
    expect(safeRedirectUrl("data:text/html,oi")).toBeNull();
    expect(safeRedirectUrl("http://evil.com/cb")).toBeNull();
    expect(safeRedirectUrl("não é url")).toBeNull();
    expect(safeRedirectUrl(null)).toBeNull();
  });
});

describe("hostOf / describeScopes", () => {
  it("mostra só o domínio e traduz escopos", () => {
    expect(hostOf("https://claude.ai/api/mcp/auth_callback")).toBe("claude.ai");
    expect(describeScopes("openid email profile")).toEqual(["identificação", "e-mail", "nome"]);
    expect(describeScopes("")).toEqual([]);
  });
});
