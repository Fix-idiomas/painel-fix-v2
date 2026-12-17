// Catálogo das ferramentas MCP.
//
// LEITURA (kind "read"): consultas; o banco só deixa o token do MCP chamar as RPCs
// da lista fechada c_leitura (hook public.mcp_somente_leitura).
// ESCRITA (kind "write"): sempre em DUAS ETAPAS — "preparar_*" devolve um resumo +
// código de confirmação (nada é alterado); "confirmar_*" executa só com esse
// código (uso único, 10 min, preso ao usuário e ao que foi resumido). Permissão,
// regras e auditoria (mcp_audit_log) ficam no banco; o hook só aceita as RPCs da
// lista c_escrita. Nova ferramenta de escrita = nova revisão de segurança.
import {
  contasDoDiaInput,
  resumoDoMesInput,
  mensalidadesDoMesInput,
  alunosAtivosInput,
  prepararBaixaMensalidadesInput,
  confirmarBaixaMensalidadesInput,
} from "./schemas";
import { contasDoDia } from "./tools/contasDoDia";
import { resumoDoMes } from "./tools/resumoDoMes";
import { mensalidadesDoMes } from "./tools/mensalidadesDoMes";
import { alunosAtivos } from "./tools/alunosAtivos";
import { prepararBaixaMensalidades, confirmarBaixaMensalidades } from "./tools/baixaMensalidades";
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
      "vencimento, status (pago, pendente ou atrasado) e data do pagamento, com totais. Canceladas não aparecem. " +
      "O campo 'id' identifica a mensalidade para preparar_baixa_mensalidades.",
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

export const WRITE_TOOLS: ToolDef[] = [
  {
    name: "preparar_baixa_mensalidades",
    kind: "write",
    title: "Preparar baixa de mensalidades",
    description:
      "PRIMEIRA ETAPA para dar baixa (marcar como paga) em mensalidades. NÃO altera nada: confere as mensalidades " +
      "(pelos ids de mensalidades_do_mes ou contas_do_dia) e devolve um resumo (aluno, valor, total, data do pagamento) " +
      "e um codigo_confirmacao. Só mensalidades pendentes entram; pagas, canceladas ou não encontradas vêm em " +
      "ignoradas/nao_encontradas. Máximo 50 por vez. Depois de chamar, MOSTRE o resumo ao usuário e PERGUNTE se " +
      "pode dar baixa; só então use confirmar_baixa_mensalidades.",
    inputSchema: prepararBaixaMensalidadesInput,
    run: (db, args) => prepararBaixaMensalidades(db, args),
  },
  {
    name: "confirmar_baixa_mensalidades",
    kind: "write",
    title: "Confirmar baixa de mensalidades",
    description:
      "SEGUNDA ETAPA: dá baixa nas mensalidades resumidas por preparar_baixa_mensalidades. Use SOMENTE depois que o " +
      "usuário confirmar explicitamente, nesta conversa, o resumo mostrado. Recebe o codigo_confirmacao (uso único, " +
      "vale 10 minutos). Cada baixa fica registrada (quem, quando, antes e depois). Para desfazer, o usuário reabre " +
      "a mensalidade na tela Financeiro → Mensalidades.",
    inputSchema: confirmarBaixaMensalidadesInput,
    run: (db, args) => confirmarBaixaMensalidades(db, args),
  },
];
