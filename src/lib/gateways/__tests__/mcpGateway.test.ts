import { describe, it, expect, vi, beforeEach } from "vitest";
import { createSupabaseMock } from "./supabaseMock";

const mock = createSupabaseMock();
vi.mock("@/lib/supabaseClient", () => ({ supabase: mock }));

const { mcpGateway } = await import("../mcpGateway");
const COD = "33333333-3333-4333-8333-333333333333";

beforeEach(() => {
  vi.clearAllMocks();
  mock._rpcResults = {};
});

describe("mcpGateway — pedidos do MCP confirmados no site", () => {
  it("getMcpConfirmacao lê o resumo genérico via GET", async () => {
    mock._rpcResults.mcp_confirmacao_ver = { data: { acao: "registro_aula", estado: "pendente" }, error: null };
    const r = await mcpGateway.getMcpConfirmacao(COD);
    expect(mock.rpc).toHaveBeenCalledWith("mcp_confirmacao_ver", { p_codigo: COD }, { get: true });
    expect(r.acao).toBe("registro_aula");
  });

  it("confirmMcpConfirmacao confirma via POST", async () => {
    mock._rpcResults.mcp_confirmacao_confirmar = { data: { acao: "baixa_mensalidades", baixadas: 2 }, error: null };
    const r = await mcpGateway.confirmMcpConfirmacao(COD);
    expect(mock.rpc).toHaveBeenCalledWith("mcp_confirmacao_confirmar", { p_codigo: COD });
    expect(r.baixadas).toBe(2);
  });

  it("mensagem MCP do banco chega limpa; código vazio é recusado", async () => {
    mock._rpcResults.mcp_confirmacao_confirmar = { data: null, error: { code: "P0001", message: "MCP: este código já foi usado; nada foi registrado de novo." } };
    await expect(mcpGateway.confirmMcpConfirmacao(COD)).rejects.toThrow(/^este código já foi usado/);
    await expect(mcpGateway.confirmMcpConfirmacao("")).rejects.toThrow("obrigatório");
  });

  it("não engole outros erros", async () => {
    mock._rpcResults.mcp_confirmacao_ver = { data: null, error: { code: "42501", message: "permission denied" } };
    await expect(mcpGateway.getMcpConfirmacao(COD)).rejects.toThrow();
  });
});
