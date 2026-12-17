// resumo_do_mes(mes, ano): entradas, saídas, saldo, caixa, repasse estimado a
// professores e contas pendentes do mês.
//
// A regra vive no banco (RPC fin_resumo_mes) — a MESMA que a tela Financeiro
// usa: vencimento em mês fechado, cancelados fora, caixa = pago no mês, outras
// receitas nas entradas, repasse a professores estimado e à parte. Chamada via
// GET (transação somente leitura), com o token do usuário (RLS).
import { check } from "../format";
import { resumoDoMesInput, resolveMonth, type MesAnoArgs } from "../schemas";
import type { Db } from "./common";

export async function resumoDoMes(db: Db, rawArgs: MesAnoArgs, today: string) {
  const args = resumoDoMesInput.parse(rawArgs ?? {});
  const { mes, ano } = resolveMonth(args, today);

  const res = await db.rpc("fin_resumo_mes", { p_ano: ano, p_mes: mes, p_pendentes: true }, { get: true });
  return check<Record<string, unknown>>(res, "resumo do mês");
}
