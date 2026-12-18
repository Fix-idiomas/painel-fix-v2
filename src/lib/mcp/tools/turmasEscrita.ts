// Turmas: PREPARAR a mudança da grade (dias/horários) e a troca de turma de um
// aluno. Nada é gravado pela IA: a confirmação é do usuário, NO SITE (o banco
// recusa confirmação vinda de token OAuth). Regras, avisos e auditoria no banco.
import { checkEscrita } from "../format";
import {
  prepararGradeTurmaInput,
  prepararTrocaTurmaInput,
  type PrepararGradeTurmaArgs,
  type PrepararTrocaTurmaArgs,
} from "../schemas";
import { linkConfirmacao } from "./baixaMensalidades";
import type { Db } from "./common";

const AVISO_CONFIRMACAO =
  "Mostre o resumo ao usuário (antes/depois e os avisos) e entregue o link_confirmacao: só muda quando ELE abrir o " +
  "link, logado no fixdash, e clicar em Confirmar (vale 15 minutos). Você não consegue confirmar por ele. Não diga " +
  "que foi feito.";

function comLink(d: Record<string, unknown>): Record<string, unknown> {
  const codigo = typeof d.codigo_confirmacao === "string" ? d.codigo_confirmacao : null;
  const { codigo_confirmacao: _c, ...resto } = d;
  return { ...resto, link_confirmacao: codigo ? linkConfirmacao(codigo) : null };
}

export async function prepararGradeTurma(db: Db, rawArgs: PrepararGradeTurmaArgs) {
  const a = prepararGradeTurmaInput.parse(rawArgs ?? {});
  const res = await db.rpc("mcp_grade_turma_preparar", { p_turma: a.turma_id, p_grade: a.grade });
  const d = comLink(checkEscrita<Record<string, unknown>>(res, "mudança de grade"));
  return { ...d, proximo_passo: "NADA FOI ALTERADO AINDA. " + AVISO_CONFIRMACAO };
}

export async function prepararTrocaTurma(db: Db, rawArgs: PrepararTrocaTurmaArgs) {
  const a = prepararTrocaTurmaInput.parse(rawArgs ?? {});
  const res = await db.rpc("mcp_troca_turma_preparar", {
    p_aluno: a.aluno_id,
    p_turma_destino: a.turma_destino_id,
    p_turma_origem: a.turma_origem_id ?? null,
  });
  const d = comLink(checkEscrita<Record<string, unknown>>(res, "troca de turma"));
  return { ...d, proximo_passo: "NADA FOI ALTERADO AINDA. " + AVISO_CONFIRMACAO };
}
