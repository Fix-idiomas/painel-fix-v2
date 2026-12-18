// contas_do_dia(data): contas a pagar (gastos) e a receber (mensalidades e
// outras receitas) com vencimento na data. Canceladas ficam de fora.
// Dados via RPC mcp_contas_do_dia (lista fechada do MCP).
import { check, dataPagamento, money, statusPt, agregar } from "../format";
import { contasDoDiaInput, resolveMonth, type ContasDoDiaArgs } from "../schemas";
import { avisoGastosNaoGerados, type Db } from "./common";

type ExpenseRow = { id?: string; title_snapshot: string | null; category: string | null; cost_center: string | null; amount: number; status: string; due_date: string; paid_at: string | null };
type PaymentRow = { id?: string; student_name_snapshot: string | null; payer_name_snapshot: string | null; amount: number; status: string; due_date: string; paid_at: string | null };
type RevenueRow = { id?: string; title: string | null; category: string | null; amount: number; status: string; due_date: string; paid_at: string | null };
type ContasRpc = {
  gastos: ExpenseRow[];
  mensalidades: PaymentRow[];
  outras_receitas: RevenueRow[];
  gastos_no_mes: number;
  modelos_ativos: number;
};

export async function contasDoDia(db: Db, rawArgs: ContasDoDiaArgs, today: string) {
  const args = contasDoDiaInput.parse(rawArgs ?? {});
  const data = args.data ?? today;

  const res = await db.rpc("mcp_contas_do_dia", { p_data: data }, { get: true });
  const d = check<ContasRpc>(res, "contas do dia");
  const gastos = d?.gastos ?? [];
  const mensalidades = d?.mensalidades ?? [];
  const receitas = d?.outras_receitas ?? [];

  const { rotulo } = resolveMonth({ ano: Number(data.slice(0, 4)), mes: Number(data.slice(5, 7)) }, today);
  const avisos = [avisoGastosNaoGerados(Number(d?.gastos_no_mes ?? 0), Number(d?.modelos_ativos ?? 0), rotulo)].filter(Boolean);

  const aPagar = agregar(gastos, today);
  const aReceber = agregar([...mensalidades, ...receitas], today);

  return {
    data,
    hoje: today,
    a_pagar: {
      quantidade: aPagar.quantidade,
      total: aPagar.previsto,
      total_pago: aPagar.realizado,
      total_pendente: aPagar.pendente,
      // A tabela de gastos não tem "favorecido": descrição + categoria identificam a conta.
      itens: gastos.map((g) => ({
        id: g.id ?? null,
        descricao: g.title_snapshot ?? "(sem título)",
        categoria: g.category ?? null,
        centro_de_custo: g.cost_center ?? null,
        valor: money(g.amount),
        status: statusPt(g.status, g.due_date, today),
        pago_em: dataPagamento(g.paid_at),
      })),
    },
    a_receber: {
      quantidade: aReceber.quantidade,
      total: aReceber.previsto,
      total_recebido: aReceber.realizado,
      total_pendente: aReceber.pendente,
      mensalidades: mensalidades.map((p) => ({
        id: p.id ?? null,
        aluno: p.student_name_snapshot ?? "(sem nome)",
        pagador: p.payer_name_snapshot ?? null,
        valor: money(p.amount),
        status: statusPt(p.status, p.due_date, today),
        pago_em: dataPagamento(p.paid_at),
      })),
      outras_receitas: receitas.map((r) => ({
        id: r.id ?? null,
        descricao: r.title ?? "(sem título)",
        categoria: r.category ?? null,
        valor: money(r.amount),
        status: statusPt(r.status, r.due_date, today),
        pago_em: dataPagamento(r.paid_at),
      })),
    },
    avisos,
  };
}
