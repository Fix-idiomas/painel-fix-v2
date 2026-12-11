// contas_do_dia(data): contas a pagar (gastos) e a receber (mensalidades e
// outras receitas) com vencimento na data. Canceladas ficam de fora.
import { check, dataPagamento, money, statusPt, agregar } from "../format";
import { contasDoDiaInput, resolveMonth, type ContasDoDiaArgs } from "../schemas";
import { avisoGastosNaoGerados, type Db } from "./common";

type ExpenseRow = { title_snapshot: string | null; category: string | null; cost_center: string | null; amount: number; status: string; due_date: string; paid_at: string | null };
type PaymentRow = { student_name_snapshot: string | null; payer_name_snapshot: string | null; amount: number; status: string; due_date: string; paid_at: string | null };
type RevenueRow = { title: string | null; category: string | null; amount: number; status: string; due_date: string; paid_at: string | null };

export async function contasDoDia(db: Db, rawArgs: ContasDoDiaArgs, today: string) {
  const args = contasDoDiaInput.parse(rawArgs ?? {});
  const data = args.data ?? today;

  const [expRes, payRes, revRes] = await Promise.all([
    db.from("expense_entries")
      .select("title_snapshot, category, cost_center, amount, status, due_date, paid_at")
      .eq("due_date", data)
      .neq("status", "canceled")
      .order("title_snapshot", { ascending: true }),
    db.from("payments")
      .select("student_name_snapshot, payer_name_snapshot, amount, status, due_date, paid_at")
      .eq("due_date", data)
      .neq("status", "canceled")
      .order("student_name_snapshot", { ascending: true }),
    db.from("other_revenues")
      .select("title, category, amount, status, due_date, paid_at")
      .eq("due_date", data)
      .neq("status", "canceled")
      .order("title", { ascending: true }),
  ]);
  const gastos = check<ExpenseRow[]>(expRes, "contas a pagar");
  const mensalidades = check<PaymentRow[]>(payRes, "mensalidades");
  const receitas = check<RevenueRow[]>(revRes, "outras receitas");

  const { inicio, rotulo } = resolveMonth({ ano: Number(data.slice(0, 4)), mes: Number(data.slice(5, 7)) }, today);
  const avisos = [await avisoGastosNaoGerados(db, inicio, rotulo)].filter(Boolean);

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
        aluno: p.student_name_snapshot ?? "(sem nome)",
        pagador: p.payer_name_snapshot ?? null,
        valor: money(p.amount),
        status: statusPt(p.status, p.due_date, today),
        pago_em: dataPagamento(p.paid_at),
      })),
      outras_receitas: receitas.map((r) => ({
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
