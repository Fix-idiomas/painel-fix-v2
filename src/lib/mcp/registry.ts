// Catálogo das ferramentas MCP.
//
// FASE 1 — somente leitura: as 4 ferramentas abaixo (kind: "read").
// FASE 2 — escrita (NÃO liberada): ficam só DECLARADAS em WRITE_TOOLS_PLANEJADAS,
// sem implementação e sem registro no servidor. Antes de liberar qualquer uma:
//   - nova revisão de segurança (docs/MCP.md → "Pendências de segurança");
//   - confirmação explícita do dono antes de gravar (ex.: a ferramenta devolve
//     um resumo + um código de confirmação de uso único e curta validade; só
//     uma segunda chamada com esse código grava);
//   - annotations corretas (readOnlyHint: false, destructiveHint conforme o caso);
//   - registro no mcp_call_log com o id do registro alterado (sem valores pessoais).
// O servidor (server.ts) recusa subir se houver ferramenta de escrita habilitada.
import { contasDoDiaInput, resumoDoMesInput, mensalidadesDoMesInput, alunosAtivosInput } from "./schemas";
import { contasDoDia } from "./tools/contasDoDia";
import { resumoDoMes } from "./tools/resumoDoMes";
import { mensalidadesDoMes } from "./tools/mensalidadesDoMes";
import { alunosAtivos } from "./tools/alunosAtivos";
import type { Db } from "./tools/common";

export type ToolDef = {
  name: string;
  kind: "read" | "write";
  title: string;
  description: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  inputSchema: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  run: (_db: Db, _args: any, _today: string) => Promise<unknown>;
};

export const READ_TOOLS: ToolDef[] = [
  {
    name: "contas_do_dia",
    kind: "read",
    title: "Contas do dia",
    description:
      "Contas a pagar (gastos) e a receber (mensalidades e outras receitas) com vencimento numa data, " +
      "com status (pago, pendente ou atrasado), valor e data do pagamento. Use para conferir, por exemplo, " +
      "se as contas de hoje foram pagas. Gastos não têm 'favorecido' cadastrado: a descrição e a categoria " +
      "identificam a conta. Lançamentos cancelados não aparecem. Leia o campo 'avisos'.",
    inputSchema: contasDoDiaInput,
    run: contasDoDia,
  },
  {
    name: "resumo_do_mes",
    kind: "read",
    title: "Resumo do mês",
    description:
      "Totais do mês: entradas (mensalidades e outras receitas), saídas (gastos), saldo realizado e previsto, " +
      "caixa do mês (o que foi efetivamente pago dentro do mês) e repasse ESTIMADO a professores (aulas × valor " +
      "da hora, no período de pagamento que termina no mês; entra só no saldo previsto), mais a lista de contas " +
      "pendentes a pagar e a receber. Critério: vencimento dentro do mês (dia 01 ao último), o mesmo da tela " +
      "Financeiro; cancelados não entram. Leia o campo 'avisos'.",
    inputSchema: resumoDoMesInput,
    run: resumoDoMes,
  },
  {
    name: "mensalidades_do_mes",
    kind: "read",
    title: "Mensalidades do mês",
    description:
      "Mensalidades de um mês por aluno (pelo mês de competência, como na tela Mensalidades): pagador, valor, " +
      "vencimento, status (pago, pendente ou atrasado) e data do pagamento, com totais. Canceladas não aparecem.",
    inputSchema: mensalidadesDoMesInput,
    run: mensalidadesDoMes,
  },
  {
    name: "alunos_ativos",
    kind: "read",
    title: "Alunos ativos",
    description:
      "Lista de alunos ativos com valor da mensalidade, dia de vencimento e nome do pagador. " +
      "Não inclui dados pessoais como CPF, e-mail ou endereço.",
    inputSchema: alunosAtivosInput,
    run: (db) => alunosAtivos(db),
  },
];

// Fase 2 — apenas planejadas. NÃO registrar até nova revisão de segurança.
export const WRITE_TOOLS_PLANEJADAS = [
  { name: "marcar_como_pago", kind: "write", enabled: false, exigeConfirmacao: true },
  { name: "lancar_mensalidade", kind: "write", enabled: false, exigeConfirmacao: true },
] as const;
