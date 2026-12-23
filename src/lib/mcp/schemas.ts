// Validação dos parâmetros das ferramentas MCP (zod 4, objetos estritos:
// qualquer campo a mais é recusado). O SDK valida antes de chamar a ferramenta
// e a ferramenta valida de novo (defesa em profundidade).
import { z } from "zod";

const ANO_MIN = 2020;
const ANO_MAX = 2100;

function isRealDate(s: string): boolean {
  const [y, m, d] = s.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

export const dataSchema = z
  .string()
  .max(10)
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Use o formato AAAA-MM-DD (ex.: 2026-12-11).")
  .refine(isRealDate, "Data inexistente.")
  .refine(
    (s) => s >= `${ANO_MIN}-01-01` && s <= `${ANO_MAX}-12-31`,
    `Data fora do intervalo aceito (${ANO_MIN}–${ANO_MAX}).`
  );

export const mesSchema = z.number().int().min(1).max(12);
export const anoSchema = z.number().int().min(ANO_MIN).max(ANO_MAX);

export const contasDoDiaInput = z.strictObject({
  data: dataSchema
    .optional()
    .describe("Data no formato AAAA-MM-DD. Se omitida, usa hoje (fuso de São Paulo)."),
});

const mesAnoShape = {
  mes: mesSchema.optional().describe("Mês de 1 a 12. Se omitido, usa o mês atual (fuso de São Paulo)."),
  ano: anoSchema.optional().describe("Ano com 4 dígitos. Se omitido, usa o ano atual."),
};

export const resumoDoMesInput = z.strictObject(mesAnoShape);
export const mensalidadesDoMesInput = z.strictObject(mesAnoShape);
export const alunosAtivosInput = z.strictObject({});

export type ContasDoDiaArgs = z.infer<typeof contasDoDiaInput>;
export type MesAnoArgs = z.infer<typeof resumoDoMesInput>;

// Resolve mês/ano (com padrão no mês atual de SP) → "YYYY-MM-01" e o 1º dia do mês seguinte.
export function resolveMonth(args: MesAnoArgs, today: string) {
  const ano = args.ano ?? Number(today.slice(0, 4));
  const mes = args.mes ?? Number(today.slice(5, 7));
  const pad = (n: number) => String(n).padStart(2, "0");
  const inicio = `${ano}-${pad(mes)}-01`;
  const prox = mes === 12 ? `${ano + 1}-01-01` : `${ano}-${pad(mes + 1)}-01`;
  return { ano, mes, inicio, proximo: prox, rotulo: `${pad(mes)}/${ano}` };
}

// ---- Escrita: preparar baixa de mensalidades (a confirmação é no site) ----

export const prepararBaixaMensalidadesInput = z.strictObject({
  ids: z
    .array(z.uuid())
    .min(1)
    .max(50)
    .describe("Ids das mensalidades (campo 'id' de mensalidades_do_mes ou contas_do_dia). Máximo 50."),
  pago_em: dataSchema
    .optional()
    .describe("Data do pagamento (AAAA-MM-DD). Se omitida, usa hoje (fuso de São Paulo). Não pode ser futura."),
});


export type PrepararBaixaArgs = z.infer<typeof prepararBaixaMensalidadesInput>;

// ---- Pedagógico ----

export const turmasInput = z.strictObject({});

export const aulasDaTurmaInput = z.strictObject({
  turma_id: z.uuid().describe("Id da turma (campo 'id' de turmas)."),
  limite: z.number().int().min(1).max(50).optional().describe("Quantas aulas recentes trazer (1–50; padrão 10)."),
});

const horaSchema = z
  .string()
  .regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use HH:MM (ex.: 08:30).");

export const prepararRegistroAulaInput = z.strictObject({
  turma_id: z.uuid().describe("Id da turma (campo 'id' de turmas)."),
  data: dataSchema.describe("Data da aula (AAAA-MM-DD). Não pode ser futura."),
  hora: horaSchema.optional().describe("Horário de início (HH:MM). Se omitido, usa a grade da turma."),
  duracao_horas: z.number().gt(0).max(8).optional().describe("Duração em horas (ex.: 0.5, 1). Se omitida, usa a grade da turma (ou 0,5)."),
  conteudo: z.string().max(2000).optional().describe("Conteúdo ministrado na aula (até 2000 caracteres)."),
  presencas: z
    .array(
      z.strictObject({
        aluno_id: z.uuid().describe("Id do aluno (de turmas → alunos)."),
        presente: z.boolean(),
        observacao: z.string().max(300).optional(),
      })
    )
    .max(100)
    .optional()
    .describe("Presença dos alunos. Alunos ativos da turma não informados ficam como PRESENTES."),
});

export type AulasDaTurmaArgs = z.infer<typeof aulasDaTurmaInput>;
export type PrepararRegistroAulaArgs = z.infer<typeof prepararRegistroAulaInput>;

// ---- Gastos e outras receitas ----

const tipoLancamentoSchema = z
  .enum(["gasto", "outra_receita"])
  .describe('"gasto" (conta a pagar) ou "outra_receita" (receita que não é mensalidade).');

export const lancamentosInput = z.strictObject({
  tipo: tipoLancamentoSchema,
  de: dataSchema.optional().describe("Vencimento a partir de (AAAA-MM-DD). Padrão: 1º dia do mês atual."),
  ate: dataSchema.optional().describe("Vencimento até (AAAA-MM-DD). Padrão: fim do mês de 'de'. Máximo 400 dias."),
  situacao: z
    .enum(["todos", "pendentes", "atrasados", "pagos"])
    .optional()
    .describe("Filtro: todos (padrão), pendentes, atrasados ou pagos. Cancelados nunca aparecem."),
});

export const categoriasGastoInput = z.strictObject({});

export const prepararBaixaLancamentosInput = z.strictObject({
  tipo: tipoLancamentoSchema,
  ids: z.array(z.uuid()).min(1).max(50).describe("Ids dos lançamentos (de 'lancamentos' ou contas_do_dia). Máximo 50."),
  pago_em: dataSchema
    .optional()
    .describe("Data do pagamento (AAAA-MM-DD). Se omitida, hoje (fuso de São Paulo). Não pode ser futura."),
});

export const prepararLancamentoInput = z.strictObject({
  tipo: tipoLancamentoSchema,
  descricao: z.string().min(1).max(200).describe("Descrição do lançamento (ex.: 'Conta de luz')."),
  valor: z.number().gt(0).max(1_000_000).describe("Valor em reais (ex.: 150.9)."),
  vencimento: dataSchema.describe("Vencimento (AAAA-MM-DD). A competência é o mês do vencimento."),
  categoria: z
    .string()
    .max(60)
    .optional()
    .describe("Gasto: uma das categorias de categorias_gasto (ou omita). Outra receita: texto livre."),
  centro_custo: z.enum(["PJ", "PF"]).optional().describe("Só para gasto: PJ (padrão) ou PF."),
  pago_em: dataSchema
    .optional()
    .describe(
      "Se já foi pago/recebido, a data (AAAA-MM-DD; não futura). Omita para lançar como pendente. Parcelado: vale só para a 1ª parcela."
    ),
  parcelas: z
    .number()
    .int()
    .min(1)
    .max(48)
    .optional()
    .describe(
      "Número de parcelas mensais (1–48; padrão 1). 'valor' é o de CADA parcela; 'vencimento' é o da 1ª; as demais vencem no mesmo dia dos meses seguintes. Tudo num único link de confirmação."
    ),
});

export type LancamentosArgs = z.infer<typeof lancamentosInput>;
export type PrepararBaixaLancamentosArgs = z.infer<typeof prepararBaixaLancamentosInput>;
export type PrepararLancamentoArgs = z.infer<typeof prepararLancamentoInput>;

// ---- Administrativo (somente leitura) ----

export const fichaAlunoInput = z.strictObject({
  aluno: z
    .string()
    .trim()
    .min(2)
    .max(100)
    .describe("Nome (ou parte do nome) do aluno, ou o id. Se houver vários com o nome, volta a lista de candidatos."),
});

export const repasseProfessoresInput = z.strictObject(mesAnoShape);
export const pendenciasCadastroInput = z.strictObject({});

export type FichaAlunoArgs = z.infer<typeof fichaAlunoInput>;

// ---- Turmas: grade e troca de turma (escrita; só preparam) ----

export const prepararGradeTurmaInput = z.strictObject({
  turma_id: z.uuid().describe("Id da turma (campo 'id' de turmas)."),
  grade: z
    .array(
      z.strictObject({
        dia_semana: z.number().int().min(0).max(6).describe("Dia da semana: 0=domingo, 1=segunda … 6=sábado."),
        hora: horaSchema.describe("Horário de início (HH:MM)."),
        duracao_horas: z.number().gt(0).max(8).describe("Duração em horas (ex.: 0.5, 1, 1.5)."),
      })
    )
    .min(1)
    .max(7)
    .describe("A grade COMPLETA nova da turma (substitui a atual). Inclua também os horários que não mudam."),
});

export const prepararTrocaTurmaInput = z.strictObject({
  aluno_id: z.uuid().describe("Id do aluno (de turmas → alunos, ou de ficha_aluno)."),
  turma_destino_id: z.uuid().describe("Id da turma em que o aluno vai ENTRAR."),
  turma_origem_id: z
    .uuid()
    .optional()
    .describe("Id da turma de que o aluno vai SAIR. Se omitido, o aluno só é incluído e continua nas turmas atuais."),
});

export type PrepararGradeTurmaArgs = z.infer<typeof prepararGradeTurmaInput>;
export type PrepararTrocaTurmaArgs = z.infer<typeof prepararTrocaTurmaInput>;
