// Conversa com o handler MCP real (mcp-handler + SDK) via Streamable HTTP,
// sem rede: garante que o protocolo, os esquemas e as marcações saem certos.
import { describe, it, expect } from "vitest";
import { createMcpHandler } from "mcp-handler";
import { registerTools } from "../server";

const handler = createMcpHandler((server) => registerTools(server), {
  serverInfo: { name: "painel-fix", version: "1.0.0" },
});

async function rpc(method: string, params: Record<string, unknown> = {}, id = 1) {
  const res = await handler(
    new Request("http://localhost/api/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": "2025-06-18",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
    })
  );
  const text = await res.text();
  // resposta pode vir como JSON ou como evento SSE ("data: {...}")
  const json = text.trim().startsWith("{")
    ? JSON.parse(text)
    : JSON.parse(text.split("\n").find((l) => l.startsWith("data: "))!.slice(6));
  return { status: res.status, json };
}

describe("handler MCP (protocolo)", () => {
  it("initialize responde com o nome do servidor e suporte a ferramentas", async () => {
    const { status, json } = await rpc("initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "teste", version: "1" },
    });
    expect(status).toBe(200);
    expect(json.result.serverInfo.name).toBe("painel-fix");
    expect(json.result.capabilities.tools).toBeDefined();
  });

  it("tools/list traz 11 de leitura e 6 de escrita (preparar), com esquemas estritos", async () => {
    const { json } = await rpc("tools/list", {}, 2);
    const tools = json.result.tools;
    expect(tools.map((t: { name: string }) => t.name)).toEqual([
      "contas_do_dia", "resumo_do_mes", "mensalidades_do_mes", "alunos_ativos", "turmas", "aulas_da_turma",
      "lancamentos", "categorias_gasto", "ficha_aluno", "repasse_professores", "pendencias_cadastro",
      "preparar_baixa_mensalidades", "preparar_registro_aula", "preparar_baixa_lancamentos", "preparar_lancamento",
      "preparar_grade_turma", "preparar_troca_turma",
    ]);
    for (const t of tools) {
      expect(t.annotations.readOnlyHint).toBe(!t.name.startsWith("preparar_"));
      expect(t.annotations.destructiveHint).toBe(false);
      expect(t.inputSchema.type).toBe("object");
      expect(t.inputSchema.additionalProperties).toBe(false);
    }
    const contas = tools.find((t: { name: string }) => t.name === "contas_do_dia");
    expect(contas.inputSchema.properties.data.type).toBe("string");
    const resumo = tools.find((t: { name: string }) => t.name === "resumo_do_mes");
    expect(resumo.inputSchema.properties.mes).toMatchObject({ type: "integer", minimum: 1, maximum: 12 });
  });

  it("tools/call sem autenticação devolve erro, sem dados", async () => {
    const { json } = await rpc("tools/call", { name: "alunos_ativos", arguments: {} }, 3);
    expect(json.result.isError).toBe(true);
    expect(json.result.content[0].text).toBe("Não autenticado.");
  });

  it("tools/call com parâmetro inválido é recusado pelo esquema", async () => {
    const { json } = await rpc("tools/call", { name: "resumo_do_mes", arguments: { mes: 13 } }, 4);
    const falhou = json.error != null || json.result?.isError === true;
    expect(falhou).toBe(true);
  });
});
