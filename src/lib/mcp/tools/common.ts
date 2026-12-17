// Tipos e utilidades compartilhados pelas ferramentas MCP.
//
// `Db` é o cliente Supabase criado com o TOKEN DO USUÁRIO + anon key. O token
// OAuth do MCP só consegue chamar as RPCs da LISTA FECHADA no banco (hook
// public.mcp_somente_leitura) — nada de ler tabelas direto. As RPCs são
// SECURITY INVOKER: o RLS do usuário continua valendo. Nenhuma ferramenta usa a
// service role.

export type Db = {
  // Só para mcp_call_log (limite de uso e registro de chamadas).
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  from: (_table: string) => any;
  // RPCs de leitura (sempre com { get: true }: transação somente leitura).
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  rpc: (_fn: string, _args?: Record<string, unknown>, _opts?: { get?: boolean }) => any;
};

// Gastos recorrentes só viram lançamento quando alguém clica em "Gerar" no mês
// (não há cron). Sem isso, "nenhuma conta a pagar" pode ser falso — avisa.
export function avisoGastosNaoGerados(gastosNoMes: number, modelosAtivos: number, rotulo: string): string | null {
  if (gastosNoMes > 0 || modelosAtivos === 0) return null;
  return (
    `Os gastos recorrentes de ${rotulo} ainda não foram gerados (${modelosAtivos} modelo(s) ativo(s)). ` +
    `As contas a pagar deste mês podem estar incompletas — gere em Financeiro → Gastos.`
  );
}
