// Dar baixa em mensalidades — o MCP só PREPARA; quem confirma é o usuário, no site.
//   preparar_baixa_mensalidades → resumo + LINK de confirmação (nada é alterado)
//   o usuário abre o link logado no fixdash e clica em Confirmar
//     (/mcp/confirmar/<código> → RPC mcp_baixa_mensalidades_confirmar)
// O banco recusa a confirmação vinda de token OAuth (claim client_id): a IA não
// consegue confirmar sozinha. Regras, permissão e auditoria ficam no banco.
import { checkEscrita, money } from "../format";
import { prepararBaixaMensalidadesInput, type PrepararBaixaArgs } from "../schemas";
import type { Db } from "./common";

type Item = { id: string; aluno: string | null; pagador?: string | null; competencia?: string; vencimento?: string; valor?: number; motivo?: string };

export function linkConfirmacao(codigo: string): string {
  const base = (process.env.APP_URL || "https://fixdash.com.br").replace(/\/+$/, "");
  return `${base}/mcp/confirmar/${encodeURIComponent(codigo)}`;
}

export async function prepararBaixaMensalidades(db: Db, rawArgs: PrepararBaixaArgs) {
  const args = prepararBaixaMensalidadesInput.parse(rawArgs ?? {});
  const res = await db.rpc("mcp_baixa_mensalidades_preparar", { p_ids: args.ids, p_pago_em: args.pago_em ?? null });
  const d = checkEscrita<Record<string, unknown>>(res, "mensalidades para baixa");
  const quantidade = Number(d.quantidade ?? 0);
  const codigo = typeof d.codigo_confirmacao === "string" ? d.codigo_confirmacao : null;
  return {
    link_confirmacao: codigo ? linkConfirmacao(codigo) : null,
    expira_em: d.expira_em ?? null,
    pago_em: d.pago_em,
    quantidade,
    total: money(d.total),
    mensalidades: ((d.mensalidades as Item[]) ?? []).map((m) => ({ ...m, valor: money(m.valor) })),
    ignoradas: (d.ignoradas as Item[]) ?? [],
    nao_encontradas: Number(d.nao_encontradas ?? 0),
    proximo_passo:
      quantidade > 0
        ? "NADA FOI ALTERADO. Mostre o resumo ao usuário e entregue o link_confirmacao: a baixa só acontece quando " +
          "ELE abrir o link, logado no fixdash, e clicar em Confirmar (vale 15 minutos). Você não consegue confirmar " +
          "por ele. Não diga que a baixa foi feita."
        : "Nenhuma mensalidade pendente entre as informadas; nada a confirmar.",
  };
}
