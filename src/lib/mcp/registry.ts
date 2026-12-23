// Catálogo das ferramentas MCP.
//
// LEITURA (kind "read"): consultas; o banco só deixa o token do MCP chamar as RPCs
// da lista fechada c_leitura (hook public.mcp_somente_leitura).
// ESCRITA (kind "write"): o MCP só PREPARA. "preparar_*" devolve um resumo + um
// LINK; quem confirma é o usuário, logado no site (o banco recusa confirmação
// vinda de token OAuth — no 1º teste real a IA confirmou sozinha). Permissão,
// regras e auditoria (mcp_audit_log) ficam no banco; o hook só aceita as RPCs da
// lista c_escrita. Nova ferramenta de escrita = nova revisão de segurança.
import {
  contasDoDiaInput,
  resumoDoMesInput,
  mensalidadesDoMesInput,
  alunosAtivosInput,
  prepararBaixaMensalidadesInput,
  turmasInput,
  aulasDaTurmaInput,
  prepararRegistroAulaInput,
  lancamentosInput,
  categoriasGastoInput,
  prepararBaixaLancamentosInput,
  prepararLancamentoInput,
  fichaAlunoInput,
  repasseProfessoresInput,
  pendenciasCadastroInput,
  prepararGradeTurmaInput,
  prepararTrocaTurmaInput,
} from "./schemas";
import { contasDoDia } from "./tools/contasDoDia";
import { resumoDoMes } from "./tools/resumoDoMes";
import { mensalidadesDoMes } from "./tools/mensalidadesDoMes";
import { alunosAtivos } from "./tools/alunosAtivos";
import { prepararBaixaMensalidades } from "./tools/baixaMensalidades";
import { turmas, aulasDaTurma, prepararRegistroAula } from "./tools/aulas";
import { lancamentos, categoriasGasto, prepararBaixaLancamentos, prepararLancamento } from "./tools/lancamentos";
import { fichaAluno, repasseProfessores, pendenciasCadastro } from "./tools/administrativo";
import { prepararGradeTurma, prepararTrocaTurma } from "./tools/turmasEscrita";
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
  {
    name: "turmas",
    kind: "read",
    title: "Turmas",
    description:
      "Turmas da escola com professor, grade (dia da semana 0=domingo, horário e duração), alunos ativos (id e nome) " +
      "e data da última aula registrada. Use os ids para aulas_da_turma e preparar_registro_aula.",
    inputSchema: turmasInput,
    run: (db) => turmas(db),
  },
  {
    name: "aulas_da_turma",
    kind: "read",
    title: "Aulas da turma",
    description:
      "Últimas aulas registradas de uma turma: data e hora, duração, conteúdo ministrado, presentes e ausentes. " +
      "Útil para saber em que ponto do conteúdo a turma está.",
    inputSchema: aulasDaTurmaInput,
    run: (db, args) => aulasDaTurma(db, args),
  },
  {
    name: "lancamentos",
    kind: "read",
    title: "Gastos ou outras receitas por período",
    description:
      "Lista gastos (contas a pagar) ou outras receitas por período de vencimento, com id, descrição, categoria, " +
      "centro de custo, valor, vencimento, situação (pendente, atrasado, pago) e data do pagamento. Filtre por " +
      "situação (ex.: 'atrasados' para contas vencidas). Período máximo 400 dias; até 300 itens. Use os ids em " +
      "preparar_baixa_lancamentos.",
    inputSchema: lancamentosInput,
    run: (db, args) => lancamentos(db, args),
  },
  {
    name: "categorias_gasto",
    kind: "read",
    title: "Categorias de gasto",
    description: "Categorias de gasto cadastradas e ativas (use uma delas ao lançar um gasto).",
    inputSchema: categoriasGastoInput,
    run: (db) => categoriasGasto(db),
  },
  {
    name: "ficha_aluno",
    kind: "read",
    title: "Ficha do aluno",
    description:
      "Ficha de UM aluno (ativo ou inativo), buscando por nome, parte do nome ou id: situação, valor e dia de " +
      "vencimento da mensalidade, pagador, turmas e professor, frequência nos últimos 90 dias (aulas, presenças, " +
      "faltas, última aula), mensalidades dos últimos 12 meses e próximos 2 (com id, situação e data do pagamento) " +
      "e total em aberto/atrasado. Se vários alunos combinarem com o nome, volta só 'candidatos' (id e nome): " +
      "pergunte qual é e chame de novo com o id. Não inclui CPF, e-mail, endereço nem data de nascimento.",
    inputSchema: fichaAlunoInput,
    run: (db, args) => fichaAluno(db, args),
  },
  {
    name: "repasse_professores",
    kind: "read",
    title: "Repasse aos professores",
    description:
      "Repasse ESTIMADO a cada professor no período de pagamento que termina no mês (regra do dia de corte da " +
      "escola): aulas, horas e valor (aulas registradas × valor-hora do professor). É estimativa, não pagamento " +
      "lançado. Lista também professores ativos sem aulas no período. Leia 'avisos' (período em andamento, " +
      "professor sem valor-hora).",
    inputSchema: repasseProfessoresInput,
    run: (db, args) => repasseProfessores(db, args),
  },
  {
    name: "pendencias_cadastro",
    kind: "read",
    title: "Pendências de cadastro",
    description:
      "O que está faltando ou merece atenção nos cadastros, por tipo (só id e nome, até 50 por tipo): alunos ativos " +
      "sem pagador, sem valor ou dia de vencimento da mensalidade, sem turma, sem mensalidade no mês atual ou sem " +
      "aula há 30 dias; alunos inativos com mensalidade em aberto (inativar não cancela); pagadores de alunos " +
      "ativos sem e-mail (não recebem cobrança); turmas sem professor ou sem alunos; professores ativos sem " +
      "valor-hora. Só aparecem os tipos com pendência.",
    inputSchema: pendenciasCadastroInput,
    run: (db) => pendenciasCadastro(db),
  },
];

export const WRITE_TOOLS: ToolDef[] = [
  {
    name: "preparar_baixa_mensalidades",
    kind: "write",
    title: "Preparar baixa de mensalidades",
    description:
      "Prepara a baixa (marcar como paga) de mensalidades, pelos ids de mensalidades_do_mes ou contas_do_dia. " +
      "NÃO altera nada: devolve um resumo (aluno, valor, total, data do pagamento) e um link_confirmacao. A baixa só " +
      "acontece quando o USUÁRIO abre esse link, logado no fixdash, e clica em Confirmar (vale 15 minutos) — você " +
      "não consegue confirmar por ele. Mostre o resumo, entregue o link e não diga que a baixa foi feita. Só " +
      "mensalidades pendentes entram; pagas, canceladas ou não encontradas vêm em ignoradas/nao_encontradas. " +
      "Máximo 50 por vez.",
    inputSchema: prepararBaixaMensalidadesInput,
    run: (db, args) => prepararBaixaMensalidades(db, args),
  },
  {
    name: "preparar_registro_aula",
    kind: "write",
    title: "Preparar registro de aula",
    description:
      "Prepara o registro de uma aula ministrada (turma, data, horário, duração, conteúdo e presença). NÃO registra " +
      "nada: devolve um resumo e um link_confirmacao. A aula só é registrada quando o USUÁRIO abre esse link, logado " +
      "no fixdash, e clica em Confirmar (vale 15 minutos) — você não consegue confirmar por ele. Horário e duração " +
      "omitidos vêm da grade da turma. Alunos não informados em 'presencas' ficam como presentes. Leia 'avisos' " +
      "(ex.: já existe aula da turma no mesmo dia). Aula registrada entra no repasse ao professor.",
    inputSchema: prepararRegistroAulaInput,
    run: (db, args) => prepararRegistroAula(db, args),
  },
  {
    name: "preparar_baixa_lancamentos",
    kind: "write",
    title: "Preparar baixa de gastos ou outras receitas",
    description:
      "Prepara a baixa (marcar como pago/recebido) de gastos ou de outras receitas, pelos ids de 'lancamentos' ou " +
      "contas_do_dia. NÃO altera nada: devolve um resumo e um link_confirmacao. A baixa só acontece quando o USUÁRIO " +
      "abre o link, logado no fixdash, e clica em Confirmar (vale 15 minutos) — você não consegue confirmar por ele. " +
      "Só pendentes entram; máximo 50 por vez; um tipo por vez.",
    inputSchema: prepararBaixaLancamentosInput,
    run: (db, args) => prepararBaixaLancamentos(db, args),
  },
  {
    name: "preparar_lancamento",
    kind: "write",
    title: "Preparar novo gasto ou outra receita",
    description:
      "Prepara um NOVO lançamento: gasto (conta a pagar; categoria de categorias_gasto, centro PJ ou PF) ou outra " +
      "receita (categoria livre). Pode já vir pago (pago_em). Pode ser PARCELADO (parcelas: 2–48; valor = de cada " +
      "parcela; a série inteira num único link, com '(1/N)' no título). NÃO grava nada: devolve um resumo e um " +
      "link_confirmacao; só é lançado quando o USUÁRIO abre o link, logado no fixdash, e clica em Confirmar (vale 15 " +
      "minutos). Leia 'avisos' (ex.: lançamento igual já existe).",
    inputSchema: prepararLancamentoInput,
    run: (db, args) => prepararLancamento(db, args),
  },
  {
    name: "preparar_grade_turma",
    kind: "write",
    title: "Preparar mudança de horário da turma",
    description:
      "Prepara a mudança da grade (dias da semana, horários e duração) de uma turma — para aula individual, é o " +
      "horário do aluno. Envie a grade COMPLETA nova (substitui a atual; repita os horários que não mudam); veja a " +
      "atual em 'turmas'. NÃO altera nada: devolve grade antes/depois, avisos (ex.: conflito com outra turma do " +
      "professor ou dos alunos) e um link_confirmacao; só muda quando o USUÁRIO abre o link, logado no fixdash, e " +
      "clica em Confirmar (vale 15 minutos). Aulas já registradas não mudam.",
    inputSchema: prepararGradeTurmaInput,
    run: (db, args) => prepararGradeTurma(db, args),
  },
  {
    name: "preparar_troca_turma",
    kind: "write",
    title: "Preparar troca de turma do aluno",
    description:
      "Prepara a troca de turma de um aluno: sai da turma de origem (se informada) e entra na de destino. Sem " +
      "origem, o aluno só é incluído e continua nas atuais. Ids em 'turmas' e 'ficha_aluno'. NÃO altera nada: " +
      "devolve o resumo (turma de saída e de entrada com grade e professor, turmas depois da troca), avisos (turma " +
      "lotada, conflito de horário, turma que fica sem alunos) e um link_confirmacao; só muda quando o USUÁRIO abre " +
      "o link, logado no fixdash, e clica em Confirmar (vale 15 minutos). Presenças e mensalidades não mudam.",
    inputSchema: prepararTrocaTurmaInput,
    run: (db, args) => prepararTrocaTurma(db, args),
  },
];
