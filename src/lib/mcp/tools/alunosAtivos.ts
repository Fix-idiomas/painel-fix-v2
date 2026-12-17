// alunos_ativos(): alunos com status "ativo". Só nome, mensalidade, dia de
// vencimento e nome do pagador — NUNCA CPF, e-mail, endereço, nascimento ou foto.
// Dados via RPC mcp_alunos_ativos (lista fechada do MCP; a RPC já escolhe as
// colunas mínimas).
import { check, money } from "../format";
import { alunosAtivosInput } from "../schemas";
import type { Db } from "./common";

type AlunoRow = { name: string | null; monthly_value: number | null; due_day: number | null; payer_name: string | null };

export async function alunosAtivos(db: Db, rawArgs: Record<string, never> = {}) {
  alunosAtivosInput.parse(rawArgs ?? {});

  const res = await db.rpc("mcp_alunos_ativos", {}, { get: true });
  const alunos = check<AlunoRow[]>(res, "alunos") ?? [];

  return {
    quantidade: alunos.length,
    alunos: alunos.map((s) => ({
      nome: s.name ?? "(sem nome)",
      mensalidade: s.monthly_value == null ? null : money(s.monthly_value),
      dia_vencimento: s.due_day ?? null,
      pagador: s.payer_name || null,
    })),
  };
}
