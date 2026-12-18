// Pedidos preparados pelo MCP (IA) e confirmados aqui no site
// (/mcp/confirmar/[codigo]). O banco só aceita estas chamadas da sessão do site
// (sem claim client_id) — a IA não consegue confirmar.
import { supabase } from "../supabaseClient";
import { mapErr } from "./helpers";

export type McpAcao = "baixa_mensalidades" | "registro_aula";

export interface McpConfirmacao {
  acao: McpAcao;
  estado: "pendente" | "usado" | "expirado";
  criado_em: string;
  expira_em: string;
  usado_em: string | null;
  [k: string]: unknown;
}

// Mensagens das funções mcp_* ("MCP: ...", errcode P0001) são para o usuário;
// o resto segue o mapeamento padrão (nunca engolimos erro).
function mcpErr(ctx: string, error: unknown): never {
  const e = error as { code?: string; message?: string };
  if (e?.code === "P0001" && typeof e.message === "string" && e.message.startsWith("MCP: ")) {
    console.error(`[gateway] ${ctx}:`, e.message);
    throw new Error(e.message.slice(5));
  }
  return mapErr(ctx, error);
}

export const mcpGateway = {
  async getMcpConfirmacao(codigo: string): Promise<McpConfirmacao> {
    if (!codigo) throw new Error("Código de confirmação é obrigatório.");
    const { data, error } = await supabase.rpc("mcp_confirmacao_ver", { p_codigo: codigo }, { get: true });
    if (error) mcpErr("getMcpConfirmacao", error);
    return data as McpConfirmacao;
  },

  async confirmMcpConfirmacao(codigo: string): Promise<Record<string, unknown> & { acao: McpAcao }> {
    if (!codigo) throw new Error("Código de confirmação é obrigatório.");
    const { data, error } = await supabase.rpc("mcp_confirmacao_confirmar", { p_codigo: codigo });
    if (error) mcpErr("confirmMcpConfirmacao", error);
    return data as Record<string, unknown> & { acao: McpAcao };
  },
};
