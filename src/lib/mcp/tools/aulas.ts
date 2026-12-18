// Pedagógico: turmas, aulas recentes e PREPARAR o registro de uma aula.
// O registro só acontece quando o usuário confirma NO SITE (o banco recusa a
// confirmação vinda de token OAuth). Aula registrada entra no repasse aos
// professores — por isso a confirmação.
import { check, checkEscrita } from "../format";
import {
  turmasInput,
  aulasDaTurmaInput,
  prepararRegistroAulaInput,
  type AulasDaTurmaArgs,
  type PrepararRegistroAulaArgs,
} from "../schemas";
import { linkConfirmacao } from "./baixaMensalidades";
import type { Db } from "./common";

export async function turmas(db: Db, rawArgs: Record<string, never> = {}) {
  turmasInput.parse(rawArgs ?? {});
  const res = await db.rpc("mcp_turmas", {}, { get: true });
  const lista = check<unknown[]>(res, "turmas") ?? [];
  return { quantidade: lista.length, turmas: lista };
}

export async function aulasDaTurma(db: Db, rawArgs: AulasDaTurmaArgs) {
  const args = aulasDaTurmaInput.parse(rawArgs ?? {});
  const res = await db.rpc("mcp_aulas_da_turma", { p_turma: args.turma_id, p_limite: args.limite ?? 10 }, { get: true });
  const aulas = check<unknown[]>(res, "aulas da turma") ?? [];
  return { quantidade: aulas.length, aulas };
}

export async function prepararRegistroAula(db: Db, rawArgs: PrepararRegistroAulaArgs) {
  const args = prepararRegistroAulaInput.parse(rawArgs ?? {});
  const res = await db.rpc("mcp_registro_aula_preparar", {
    p_turma: args.turma_id,
    p_data: args.data,
    p_hora: args.hora ?? null,
    p_duracao_horas: args.duracao_horas ?? null,
    p_conteudo: args.conteudo ?? null,
    p_presencas: args.presencas ?? null,
  });
  const d = checkEscrita<Record<string, unknown>>(res, "registro de aula");
  const codigo = typeof d.codigo_confirmacao === "string" ? d.codigo_confirmacao : null;
  const { codigo_confirmacao: _c, ...resumo } = d;
  return {
    ...resumo,
    link_confirmacao: codigo ? linkConfirmacao(codigo) : null,
    proximo_passo:
      "NADA FOI REGISTRADO. Mostre o resumo ao usuário (turma, data, horário, duração, conteúdo, quem faltou e os " +
      "avisos) e entregue o link_confirmacao: a aula só é registrada quando ELE abrir o link, logado no fixdash, e " +
      "clicar em Confirmar (vale 15 minutos). Você não consegue confirmar por ele. Não diga que a aula foi registrada.",
  };
}
