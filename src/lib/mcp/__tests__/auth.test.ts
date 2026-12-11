import { describe, it, expect, vi } from "vitest";
import { makeVerifyToken, parseAllowedUserIds, decodeJwtPayload } from "../auth";

const DONO = "20080af0-4102-4f78-a700-682e018d1641";
const OUTRO = "0751ee35-5233-472f-8631-81acb34b4cb8";

function jwt(payload: Record<string, unknown>) {
  const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
  return `${b64({ alg: "HS256", typ: "JWT" })}.${b64(payload)}.assinatura`;
}

const REQ = new Request("https://fixdash.com.br/api/mcp");

function setup(userId: string | null, allowed = DONO) {
  const getUser = vi.fn(async () => (userId ? { id: userId } : null));
  const verify = makeVerifyToken({ getUser, allowed: () => parseAllowedUserIds(allowed) });
  return { verify, getUser };
}

describe("parseAllowedUserIds", () => {
  it("aceita só UUIDs, ignora espaços e lixo", () => {
    expect([...parseAllowedUserIds(` ${DONO} , lixo, ,${OUTRO.toUpperCase()}`)]).toEqual([DONO, OUTRO]);
    expect(parseAllowedUserIds(undefined).size).toBe(0);
  });
});

describe("decodeJwtPayload", () => {
  it("lê o payload e recusa token malformado", () => {
    expect(decodeJwtPayload(jwt({ sub: "x", client_id: "c" }))).toMatchObject({ client_id: "c" });
    expect(decodeJwtPayload("abc")).toBeNull();
    expect(decodeJwtPayload("a.!!!.c")).toBeNull();
  });
});

describe("verifyToken", () => {
  it("sem token → não autenticado (início do fluxo OAuth)", async () => {
    const { verify, getUser } = setup(DONO);
    expect(await verify(REQ, undefined)).toBeUndefined();
    expect(getUser).not.toHaveBeenCalled();
  });

  it("token sem client_id (sessão normal do app) é recusado sem consultar o Supabase", async () => {
    const { verify, getUser } = setup(DONO);
    expect(await verify(REQ, jwt({ sub: DONO }))).toBeUndefined();
    expect(getUser).not.toHaveBeenCalled();
  });

  it("token que o Supabase não confirma é recusado", async () => {
    const { verify } = setup(null);
    expect(await verify(REQ, jwt({ sub: DONO, client_id: "claude" }))).toBeUndefined();
  });

  it("outro usuário (mesmo com token válido) é recusado", async () => {
    const { verify } = setup(OUTRO);
    expect(await verify(REQ, jwt({ sub: OUTRO, client_id: "claude" }))).toBeUndefined();
  });

  it("lista de permitidos vazia recusa todos", async () => {
    const { verify } = setup(DONO, "");
    expect(await verify(REQ, jwt({ sub: DONO, client_id: "claude" }))).toBeUndefined();
  });

  it("erro ao consultar o Supabase recusa (não deixa passar)", async () => {
    const verify = makeVerifyToken({
      getUser: async () => {
        throw new Error("rede");
      },
      allowed: () => parseAllowedUserIds(DONO),
    });
    expect(await verify(REQ, jwt({ sub: DONO, client_id: "claude" }))).toBeUndefined();
  });

  it("dono com token OAuth válido → AuthInfo com userId e clientId", async () => {
    const { verify } = setup(DONO);
    const tok = jwt({ sub: DONO, client_id: "claude", exp: 2000000000 });
    expect(await verify(REQ, tok)).toEqual({
      token: tok,
      clientId: "claude",
      scopes: [],
      expiresAt: 2000000000,
      extra: { userId: DONO },
    });
  });
});
