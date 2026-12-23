// Registra as ferramentas no servidor MCP e executa cada chamada com:
// autenticação já verificada (withMcpAuth) → limite por usuário → ferramenta
// (com o token do usuário, sob RLS) → registro no mcp_call_log → resposta.
import { todaySP } from "@/lib/tz";
import { READ_TOOLS, WRITE_TOOLS, type ToolDef } from "./registry";
import { AvisoError } from "./format";
import { checkRateLimit, logCall, type CallStatus } from "./callLog";
import { userClient as defaultUserClient } from "./auth";
import type { Db } from "./tools/common";

type Deps = {
  userClient: (_token: string) => Db;
  today: () => string;
  now: () => number;
};

const defaultDeps: Deps = {
  userClient: (t) => defaultUserClient(t) as unknown as Db,
  today: () => todaySP(),
  now: () => Date.now(),
};

function erro(texto: string) {
  return { content: [{ type: "text" as const, text: texto }], isError: true };
}

// Só campos sem dado pessoal vão para o log: datas, ids de turma, horário/duração,
// QUANTIDADES (ids, presenças) e o código. Nunca conteúdo de aula, observações ou
// nomes (o detalhe de cada escrita fica em mcp_audit_log).
function paramsParaLog(args: unknown): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (args && typeof args === "object") {
    const a = args as Record<string, unknown>;
    for (const k of ["data", "mes", "ano", "pago_em", "codigo_confirmacao", "turma_id", "hora", "duracao_horas", "limite", "tipo", "de", "ate", "situacao", "vencimento", "centro_custo", "aluno_id", "turma_destino_id", "turma_origem_id", "parcelas"]) {
      const v = a[k];
      if ((typeof v === "string" && v.length <= 40) || typeof v === "number") out[k] = v;
    }
    if (Array.isArray(a.ids)) out.qtd_ids = a.ids.length;
    if (Array.isArray(a.presencas)) out.qtd_presencas = a.presencas.length;
    if (Array.isArray(a.grade)) out.qtd_horarios = a.grade.length;
  }
  return out;
}

type AuthCtx = { http?: { authInfo?: { token?: string; clientId?: string; extra?: Record<string, unknown> } } };

export async function runTool(tool: ToolDef, args: unknown, ctx: AuthCtx | undefined, deps: Deps = defaultDeps) {
  const auth = ctx?.http?.authInfo;
  const userId = typeof auth?.extra?.userId === "string" ? auth.extra.userId : null;
  if (!auth?.token || !userId) return erro("Não autenticado.");

  const db = deps.userClient(auth.token);
  const inicio = deps.now();
  const params = paramsParaLog(args);
  const registrar = (status: CallStatus) =>
    logCall(db, { userId, clientId: auth.clientId ?? null, tool: tool.name, params, status, durationMs: deps.now() - inicio });

  try {
    const rl = await checkRateLimit(db, userId, new Date(inicio));
    if (!rl.ok) {
      await registrar("rate_limited").catch(() => {});
      return erro(`Limite de uso atingido (${rl.motivo}). Tente novamente mais tarde.`);
    }
  } catch {
    return erro("Não foi possível verificar o limite de uso. Tente novamente.");
  }

  let resultado: unknown;
  let status: CallStatus = "ok";
  let mensagemErro = "Erro ao consultar os dados. Tente novamente.";
  try {
    resultado = await tool.run(db, args ?? {}, deps.today());
  } catch (e) {
    status = "error";
    const nome = (e as Error)?.name;
    if (nome === "ZodError") mensagemErro = "Parâmetros inválidos.";
    else if (e instanceof AvisoError) mensagemErro = e.message;
    console.error("[mcp] erro na ferramenta", tool.name, (e as Error)?.message);
  }

  try {
    await registrar(status);
  } catch {
    return erro("Não foi possível registrar a chamada; por segurança, nenhum dado foi retornado.");
  }

  if (status !== "ok") return erro(mensagemErro);
  return { content: [{ type: "text" as const, text: JSON.stringify(resultado) }] };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function registerTools(server: any, deps: Deps = defaultDeps) {
  for (const tool of READ_TOOLS) {
    if (tool.kind !== "read") throw new Error(`Ferramenta ${tool.name} está na lista de leitura mas não é de leitura.`);
    server.registerTool(
      tool.name,
      {
        title: tool.title,
        description: tool.description,
        inputSchema: tool.inputSchema,
        annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      },
      (args: unknown, ctx: AuthCtx) => runTool(tool, args, ctx, deps)
    );
  }
  for (const tool of WRITE_TOOLS) {
    if (tool.kind !== "write") throw new Error(`Ferramenta ${tool.name} está na lista de escrita mas não é de escrita.`);
    server.registerTool(
      tool.name,
      {
        title: tool.title,
        description: tool.description,
        inputSchema: tool.inputSchema,
        // Baixa não apaga nada e pode ser desfeita (reabrir); a confirmação em duas etapas é obrigatória.
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      },
      (args: unknown, ctx: AuthCtx) => runTool(tool, args, ctx, deps)
    );
  }
}
