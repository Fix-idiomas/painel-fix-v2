// resumo_do_mes(mes, ano): entradas, saídas e saldo do mês + contas pendentes.
// Critério igual ao do Dashboard financeiro (financeKpisGateway): VENCIMENTO
// dentro do mês, canceladas fora.
import { check, money, statusPt, agregar, somar } from "../format";
import { resumoDoMesInput, resolveMonth, type MesAnoArgs } from "../schemas";
import { avisoGastosNaoGerados, avisoTruncado, LIMITE_ITENS, type Db } from "./common";

type Row = { amount: number; status: string; due_date: string };
type ExpenseRow = Row & { title_snapshot: string | null; category: string | null };
type PaymentRow = Row & { student_name_snapshot: string | null };
type RevenueRow = Row & { title: string | null };

export async function resumoDoMes(db: Db, rawArgs: MesAnoArgs, today: string) {
  const args = resumoDoMesInput.parse(rawArgs ?? {});
  const { inicio, proximo, rotulo, mes, ano } = resolveMonth(args, today);

  const [expRes, payRes, revRes] = await Promise.all([
    db.from("expense_entries")
      .select("title_snapshot, category, amount, status, due_date")
      .gte("due_date", inicio).lt("due_date", proximo)
      .neq("status", "canceled")
      .order("due_date", { ascending: true }),
    db.from("payments")
      .select("student_name_snapshot, amount, status, due_date")
      .gte("due_date", inicio).lt("due_date", proximo)
      .neq("status", "canceled")
      .order("due_date", { ascending: true }),
    db.from("other_revenues")
      .select("title, amount, status, due_date")
      .gte("due_date", inicio).lt("due_date", proximo)
      .neq("status", "canceled")
      .order("due_date", { ascending: true }),
  ]);
  const gastos = check<ExpenseRow[]>(expRes, "gastos");
  const mensalidades = check<PaymentRow[]>(payRes, "mensalidades");
  const receitas = check<RevenueRow[]>(revRes, "outras receitas");

  const entMens = agregar(mensalidades, today);
  const entOutras = agregar(receitas, today);
  const entTotal = somar(entMens, entOutras);
  const saidas = agregar(gastos, today);

  const gastosPendentes = gastos.filter((g) => g.status !== "paid");
  const mensPendentes = mensalidades.filter((p) => p.status !== "paid");
  const recPendentes = receitas.filter((r) => r.status !== "paid");

  const avisos = [
    await avisoGastosNaoGerados(db, inicio, rotulo),
    avisoTruncado(gastosPendentes.length, "contas a pagar pendentes"),
    avisoTruncado(mensPendentes.length, "mensalidades pendentes"),
  ].filter(Boolean);

  return {
    mes,
    ano,
    criterio: "vencimento dentro do mês; lançamentos cancelados não entram",
    hoje: today,
    entradas: {
      mensalidades: entMens,
      outras_receitas: entOutras,
      total: entTotal,
    },
    saidas: { gastos: saidas },
    saldo: {
      // recebido − pago até agora
      realizado: money(entTotal.realizado - saidas.realizado),
      // tudo o que vence no mês (entradas − saídas)
      previsto: money(entTotal.previsto - saidas.previsto),
    },
    pendentes: {
      a_pagar: gastosPendentes.slice(0, LIMITE_ITENS).map((g) => ({
        descricao: g.title_snapshot ?? "(sem título)",
        categoria: g.category ?? null,
        vencimento: g.due_date,
        valor: money(g.amount),
        status: statusPt(g.status, g.due_date, today),
      })),
      a_receber_mensalidades: mensPendentes.slice(0, LIMITE_ITENS).map((p) => ({
        aluno: p.student_name_snapshot ?? "(sem nome)",
        vencimento: p.due_date,
        valor: money(p.amount),
        status: statusPt(p.status, p.due_date, today),
      })),
      a_receber_outras: recPendentes.slice(0, LIMITE_ITENS).map((r) => ({
        descricao: r.title ?? "(sem título)",
        vencimento: r.due_date,
        valor: money(r.amount),
        status: statusPt(r.status, r.due_date, today),
      })),
    },
    avisos,
  };
}
