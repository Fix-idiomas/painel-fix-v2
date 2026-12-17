// Dar baixa em mensalidades — ESCRITA em duas etapas:
//   preparar_baixa_mensalidades → resumo + código (nada é alterado)
//   confirmar_baixa_mensalidades → executa o que foi resumido (código de uso único)
// Regras, permissão e auditoria ficam no banco (mcp_baixa_mensalidades_*).
import { checkEscrita, money } from "../format";
import {
  prepararBaixaMensalidadesInput,
  confirmarBaixaMensalidadesInput,
  type PrepararBaixaArgs,
  type ConfirmarBaixaArgs,
} from "../schemas";
import type { Db } from "./common";

type Item = { id: string; aluno: string | null; pagador?: string | null; competencia?: string; vencimento?: string; valor?: number; motivo?: string };

export async function prepararBaixaMensalidades(db: Db, rawArgs: PrepararBaixaArgs) {
  const args = prepararBaixaMensalidadesInput.parse(rawArgs ?? {});
  const res = await db.rpc("mcp_baixa_mensalidades_preparar", { p_ids: args.ids, p_pago_em: args.pago_em ?? null });
  const d = checkEscrita<Record<string, unknown>>(res, "mensalidades para baixa");
  const quantidade = Number(d.quantidade ?? 0);
  return {
    codigo_confirmacao: d.codigo_confirmacao ?? null,
    expira_em: d.expira_em ?? null,
    pago_em: d.pago_em,
    quantidade,
    total: money(d.total),
    mensalidades: ((d.mensalidades as Item[]) ?? []).map((m) => ({ ...m, valor: money(m.valor) })),
    ignoradas: (d.ignoradas as Item[]) ?? [],
    nao_encontradas: Number(d.nao_encontradas ?? 0),
    proximo_passo:
      quantidade > 0
        ? "NADA FOI ALTERADO AINDA. Mostre este resumo ao usuário (alunos, valores, total e data do pagamento) e " +
          "pergunte se pode dar baixa. Só chame confirmar_baixa_mensalidades depois que o usuário disser sim " +
          "nesta conversa. O código vale 10 minutos e só pode ser usado uma vez."
        : "Nenhuma mensalidade pendente entre as informadas; nada a confirmar.",
  };
}

export async function confirmarBaixaMensalidades(db: Db, rawArgs: ConfirmarBaixaArgs) {
  const args = confirmarBaixaMensalidadesInput.parse(rawArgs ?? {});
  const res = await db.rpc("mcp_baixa_mensalidades_confirmar", { p_codigo: args.codigo_confirmacao });
  const d = checkEscrita<Record<string, unknown>>(res, "baixa de mensalidades");
  return {
    baixadas: Number(d.baixadas ?? 0),
    total: money(d.total),
    pago_em: d.pago_em,
    mensalidades: ((d.mensalidades as Item[]) ?? []).map((m) => ({ ...m, valor: money(m.valor) })),
    ignoradas: (d.ignoradas as Item[]) ?? [],
  };
}
