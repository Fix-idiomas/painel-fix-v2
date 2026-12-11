// mensalidades_do_mes(mes, ano): mensalidades por aluno, pelo MÊS DE COMPETÊNCIA
// (mesmo critério da tela Mensalidades). Canceladas ficam de fora.
import { check, dataPagamento, money, statusPt, agregar } from "../format";
import { mensalidadesDoMesInput, resolveMonth, type MesAnoArgs } from "../schemas";
import type { Db } from "./common";

type PaymentRow = {
  student_name_snapshot: string | null;
  payer_name_snapshot: string | null;
  amount: number;
  status: string;
  due_date: string;
  paid_at: string | null;
};

export async function mensalidadesDoMes(db: Db, rawArgs: MesAnoArgs, today: string) {
  const args = mensalidadesDoMesInput.parse(rawArgs ?? {});
  const { inicio, mes, ano } = resolveMonth(args, today);

  const res = await db
    .from("payments")
    .select("student_name_snapshot, payer_name_snapshot, amount, status, due_date, paid_at")
    .eq("competence_month", inicio)
    .neq("status", "canceled")
    .order("student_name_snapshot", { ascending: true });
  const rows = check<PaymentRow[]>(res, "mensalidades");

  const itens = rows.map((p) => ({
    aluno: p.student_name_snapshot ?? "(sem nome)",
    pagador: p.payer_name_snapshot ?? null,
    valor: money(p.amount),
    vencimento: p.due_date,
    status: statusPt(p.status, p.due_date, today),
    pago_em: dataPagamento(p.paid_at),
  }));
  const tot = agregar(rows, today);

  return {
    mes,
    ano,
    criterio: "mês de competência (como na tela Mensalidades); canceladas não entram",
    hoje: today,
    totais: {
      quantidade: tot.quantidade,
      previsto: tot.previsto,
      pago: tot.realizado,
      pendente: tot.pendente,
      atrasado: tot.atrasado,
      qtd_pagas: itens.filter((i) => i.status === "pago").length,
      qtd_pendentes: itens.filter((i) => i.status === "pendente").length,
      qtd_atrasadas: itens.filter((i) => i.status === "atrasado").length,
    },
    mensalidades: itens,
  };
}
