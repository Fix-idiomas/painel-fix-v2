// Leituras administrativas: ficha do aluno, repasse aos professores e
// pendências de cadastro. Somente leitura, via RPCs da lista fechada do MCP
// (SECURITY INVOKER: o RLS do usuário vale). As RPCs escolhem as colunas: NUNCA
// CPF, e-mail, endereço, nascimento ou foto.
import { checkEscrita } from "../format";
import {
  fichaAlunoInput,
  repasseProfessoresInput,
  pendenciasCadastroInput,
  type FichaAlunoArgs,
  type MesAnoArgs,
} from "../schemas";
import type { Db } from "./common";

export async function fichaAluno(db: Db, rawArgs: FichaAlunoArgs) {
  const a = fichaAlunoInput.parse(rawArgs ?? {});
  const res = await db.rpc("mcp_ficha_aluno", { p_aluno: a.aluno }, { get: true });
  return checkEscrita<Record<string, unknown>>(res, "ficha do aluno");
}

export async function repasseProfessores(db: Db, rawArgs: MesAnoArgs = {}) {
  const a = repasseProfessoresInput.parse(rawArgs ?? {});
  const res = await db.rpc("mcp_repasse_professores", { p_ano: a.ano ?? null, p_mes: a.mes ?? null }, { get: true });
  return checkEscrita<Record<string, unknown>>(res, "repasse dos professores");
}

export async function pendenciasCadastro(db: Db, rawArgs: Record<string, never> = {}) {
  pendenciasCadastroInput.parse(rawArgs ?? {});
  const res = await db.rpc("mcp_pendencias_cadastro", {}, { get: true });
  return checkEscrita<Record<string, unknown>>(res, "pendências de cadastro");
}
