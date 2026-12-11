// Registra as ferramentas no servidor MCP e executa cada chamada com:
// autenticação já verificada (withMcpAuth) → limite por usuário → ferramenta
// (com o token do usuário, sob RLS) → registro no mcp_call_log → resposta.
import { todaySP } from "@/lib/tz";
import { READ_TOOLS, WRITE_TOOLS_PLANEJADAS, type ToolDef } from "./registry";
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

// Só data/mês/ano chegam aqui (schemas estritos) — seguro para o log.
function paramsParaLog(args: unknown): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (args && typeof args === "object") {
    for (const k of ["data", "mes", "ano"]) {
      const v = (args as Record<string, unknown>)[k];
      if (typeof v === "string" || typeof v === "number") out[k] = v;
    }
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
  if (WRITE_TOOLS_PLANEJADAS.some((t) => (t as { enabled: boolean }).enabled)) {
    throw new Error("Ferramentas de escrita não podem ser habilitadas sem a revisão de segurança da fase 2.");
  }
  for (const tool of READ_TOOLS) {
    if (tool.kind !== "read") throw new Error(`Ferramenta ${tool.name} não é de leitura (fase 1 é só leitura).`);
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
}
