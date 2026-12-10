import { describe, it, expect } from "vitest";
import { displayNameOf } from "@/lib/displayName";

describe("displayNameOf", () => {
  it("usa full_name do cadastro (caso real: antes mostrava o e-mail)", () => {
    const user = { email: "x@escola.com", user_metadata: { full_name: "Bruno Monteiro" } };
    expect(displayNameOf(user, null)).toBe("Bruno Monteiro");
  });

  it("full_name tem prioridade sobre o nome salvo no vínculo (é o que 'Minha conta' edita)", () => {
    const user = { email: "x@escola.com", user_metadata: { full_name: "Nome Novo" } };
    expect(displayNameOf(user, { user_name_snapshot: "Nome Antigo" })).toBe("Nome Novo");
  });

  it("sem nome no cadastro, usa o nome salvo no vínculo com a escola", () => {
    const user = { email: "x@escola.com", user_metadata: {} };
    expect(displayNameOf(user, { user_name_snapshot: "Maria Souza" })).toBe("Maria Souza");
  });

  it("ignora nomes em branco e cai no e-mail", () => {
    const user = { email: "x@escola.com", user_metadata: { full_name: "   " } };
    expect(displayNameOf(user, { user_name_snapshot: "" })).toBe("x@escola.com");
  });

  it("sem usuário, devolve 'Usuário'", () => {
    expect(displayNameOf(null, null)).toBe("Usuário");
  });
});
