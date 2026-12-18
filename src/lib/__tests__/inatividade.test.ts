import { describe, it, expect } from "vitest";
import {
  expirou,
  lerNumero,
  decidirAoAbrir,
  LIMITE_INATIVIDADE_MS,
} from "@/lib/inatividade";

const H = 60 * 60 * 1000;
const AGORA = 1_800_000_000_000;

describe("expirou", () => {
  it("limite padrão é 4 horas", () => {
    expect(LIMITE_INATIVIDADE_MS).toBe(4 * H);
  });
  it("sem registro não expira", () => {
    expect(expirou(null, AGORA)).toBe(false);
    expect(expirou(undefined, AGORA)).toBe(false);
    expect(expirou(0, AGORA)).toBe(false);
  });
  it("dentro do limite não expira", () => {
    expect(expirou(AGORA - 3 * H, AGORA)).toBe(false);
    expect(expirou(AGORA - 4 * H, AGORA)).toBe(false);
  });
  it("passou do limite expira", () => {
    expect(expirou(AGORA - 4 * H - 1, AGORA)).toBe(true);
    expect(expirou(AGORA - 72 * H, AGORA)).toBe(true);
  });
  it("relógio voltou para trás não expulsa", () => {
    expect(expirou(AGORA + 10 * H, AGORA)).toBe(false);
  });
});

describe("lerNumero", () => {
  it("converte valores válidos e rejeita lixo", () => {
    expect(lerNumero("123")).toBe(123);
    expect(lerNumero(null)).toBeNull();
    expect(lerNumero("")).toBeNull();
    expect(lerNumero("abc")).toBeNull();
    expect(lerNumero("-5")).toBeNull();
  });
});

describe("decidirAoAbrir", () => {
  const base = {
    ultimoLoginVisto: "2026-12-10T10:00:00Z",
    ultimoLoginSessao: "2026-12-10T10:00:00Z",
    agora: AGORA,
  };
  it("mesmo login, uso recente → ok", () => {
    expect(decidirAoAbrir({ ...base, ultimoUso: AGORA - H })).toBe("ok");
  });
  it("mesmo login, uso antigo → sair", () => {
    expect(decidirAoAbrir({ ...base, ultimoUso: AGORA - 5 * H })).toBe("sair");
  });
  it("login novo recomeça mesmo com uso antigo (acabou de digitar a senha)", () => {
    expect(
      decidirAoAbrir({ ...base, ultimoLoginSessao: "2026-12-18T09:00:00Z", ultimoUso: AGORA - 50 * H })
    ).toBe("recomecar");
  });
  it("primeira vez no aparelho (nada salvo) recomeça", () => {
    expect(
      decidirAoAbrir({ ...base, ultimoLoginVisto: null, ultimoUso: null })
    ).toBe("recomecar");
  });
  it("sessão sem last_sign_in_at cai na regra do último uso", () => {
    expect(decidirAoAbrir({ ...base, ultimoLoginSessao: null, ultimoUso: AGORA - 5 * H })).toBe("sair");
    expect(decidirAoAbrir({ ...base, ultimoLoginSessao: null, ultimoUso: null })).toBe("ok");
  });
});
