// Tipos e utilidades compartilhados pelas ferramentas MCP de leitura.
//
// `Db` é o cliente Supabase criado com o TOKEN DO USUÁRIO + anon key: todas as
// consultas passam pelo RLS (só a escola do usuário, só o que ele pode ler).
// Nenhuma ferramenta usa a service role.
import { check } from "../format";

export type Db = {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  from: (_table: string) => any;
  // RPCs de leitura (sempre com { get: true }: transação somente leitura).
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  rpc: (_fn: string, _args?: Record<string, unknown>, _opts?: { get?: boolean }) => any;
};

export const LIMITE_ITENS = 300;

// Gastos recorrentes só viram lançamento quando alguém clica em "Gerar" no mês
// (não há cron). Sem isso, "nenhuma conta a pagar" pode ser falso — avisa.
export async function avisoGastosNaoGerados(db: Db, inicioMes: string, rotulo: string): Promise<string | null> {
  const entries = await db
    .from("expense_entries")
    .select("id", { count: "exact", head: true })
    .eq("competence_month", inicioMes);
  check(entries, "gastos do mês");
  if ((entries.count ?? 0) > 0) return null;

  const tpls = await db
    .from("expense_templates")
    .select("id", { count: "exact", head: true })
    .eq("active", true);
  check(tpls, "modelos de gastos");
  const n = tpls.count ?? 0;
  if (n === 0) return null;
  return (
    `Os gastos recorrentes de ${rotulo} ainda não foram gerados (${n} modelo(s) ativo(s)). ` +
    `As contas a pagar deste mês podem estar incompletas — gere em Financeiro → Gastos.`
  );
}

export function avisoTruncado(quantidade: number, oQue: string): string | null {
  return quantidade > LIMITE_ITENS
    ? `Lista de ${oQue} limitada a ${LIMITE_ITENS} itens (há ${quantidade}). Os totais consideram todos.`
    : null;
}
