// Gastos e outras receitas: consultar, PREPARAR baixa e PREPARAR novo lançamento.
// Nada é gravado pela IA: a confirmação é do usuário, NO SITE (o banco recusa
// confirmação vinda de token OAuth). Regras e auditoria ficam no banco.
import { check, checkEscrita } from "../format";
import {
  lancamentosInput,
  categoriasGastoInput,
  prepararBaixaLancamentosInput,
  prepararLancamentoInput,
  type LancamentosArgs,
  type PrepararBaixaLancamentosArgs,
  type PrepararLancamentoArgs,
} from "../schemas";
import { linkConfirmacao } from "./baixaMensalidades";
import type { Db } from "./common";

const AVISO_CONFIRMACAO =
  "Mostre o resumo ao usuário e entregue o link_confirmacao: só é gravado quando ELE abrir o link, logado no " +
  "fixdash, e clicar em Confirmar (vale 15 minutos). Você não consegue confirmar por ele. Não diga que foi feito.";

function comLink(d: Record<string, unknown>): Record<string, unknown> {
  const codigo = typeof d.codigo_confirmacao === "string" ? d.codigo_confirmacao : null;
  const { codigo_confirmacao: _c, ...resto } = d;
  return { ...resto, link_confirmacao: codigo ? linkConfirmacao(codigo) : null };
}

export async function lancamentos(db: Db, rawArgs: LancamentosArgs) {
  const a = lancamentosInput.parse(rawArgs ?? {});
  const res = await db.rpc(
    "mcp_lancamentos",
    { p_tipo: a.tipo, p_de: a.de ?? null, p_ate: a.ate ?? null, p_situacao: a.situacao ?? "todos" },
    { get: true }
  );
  return checkEscrita<Record<string, unknown>>(res, "lançamentos");
}

export async function categoriasGasto(db: Db, rawArgs: Record<string, never> = {}) {
  categoriasGastoInput.parse(rawArgs ?? {});
  const res = await db.rpc("mcp_categorias_gasto", {}, { get: true });
  const lista = check<string[]>(res, "categorias de gasto") ?? [];
  return { quantidade: lista.length, categorias: lista };
}

export async function prepararBaixaLancamentos(db: Db, rawArgs: PrepararBaixaLancamentosArgs) {
  const a = prepararBaixaLancamentosInput.parse(rawArgs ?? {});
  const res = await db.rpc("mcp_baixa_lancamentos_preparar", { p_tipo: a.tipo, p_ids: a.ids, p_pago_em: a.pago_em ?? null });
  const d = comLink(checkEscrita<Record<string, unknown>>(res, "lançamentos para baixa"));
  return {
    ...d,
    proximo_passo:
      Number(d.quantidade ?? 0) > 0
        ? "NADA FOI ALTERADO AINDA. " + AVISO_CONFIRMACAO
        : "Nenhum lançamento pendente entre os informados; nada a confirmar.",
  };
}

export async function prepararLancamento(db: Db, rawArgs: PrepararLancamentoArgs) {
  const a = prepararLancamentoInput.parse(rawArgs ?? {});
  const res = await db.rpc("mcp_lancamento_preparar", {
    p_tipo: a.tipo,
    p_descricao: a.descricao,
    p_valor: a.valor,
    p_vencimento: a.vencimento,
    p_categoria: a.categoria ?? null,
    p_centro_custo: a.centro_custo ?? null,
    p_pago_em: a.pago_em ?? null,
    p_parcelas: a.parcelas ?? 1,
  });
  const d = comLink(checkEscrita<Record<string, unknown>>(res, "novo lançamento"));
  return { ...d, proximo_passo: "NADA FOI LANÇADO AINDA. " + AVISO_CONFIRMACAO };
}
