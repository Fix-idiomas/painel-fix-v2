import { describe, it, expect, beforeEach, vi } from "vitest";
import { createSupabaseMock, type SupabaseMock } from "@/lib/gateways/__tests__/supabaseMock";
import { runTool, registerTools } from "../server";
import { READ_TOOLS, WRITE_TOOLS, type ToolDef } from "../registry";
import { LIMITES } from "../callLog";
import { AvisoError } from "../format";
import { ipAllowed, MAX_POR_IP, _resetIpLimiter } from "../ipRateLimit";

const DONO = "20080af0-4102-4f78-a700-682e018d1641";
let db: SupabaseMock;

const deps = () => ({ userClient: () => db as never, today: () => "2026-12-11", now: () => 1_000 });
const ctx = { http: { authInfo: { token: "tok", clientId: "claude", extra: { userId: DONO } } } };
const insertedLogs = () => db._calls.filter((c) => c.table === "mcp_call_log" && c.method === "insert").map((c) => c.args[0] as Record<string, unknown>);

function fakeTool(run: ToolDef["run"]): ToolDef {
  return { name: "contas_do_dia", kind: "read", title: "t", description: "d", inputSchema: {}, run };
}

beforeEach(() => {
  db = createSupabaseMock();
  db._result = { data: [], error: null };
  db._tableResults = {};
  db._consumed = {};
  db._calls = [];
  // contagens do limite: [minuto, dia], depois o insert do log
  db._tableResults.mcp_call_log = [
    { data: null, error: null, count: 0 } as never,
    { data: null, error: null, count: 0 } as never,
    { data: null, error: null },
  ];
});

describe("runTool", () => {
  it("sem autenticação → erro, sem consultar nada", async () => {
    const run = vi.fn();
    const r = await runTool(fakeTool(run), {}, undefined, deps());
    expect(r).toMatchObject({ isError: true });
    expect(run).not.toHaveBeenCalled();
  });

  it("sucesso → devolve o JSON e registra só ferramenta, cliente, status e parâmetros", async () => {
    const r = await runTool(fakeTool(async () => ({ ok: 1 })), { data: "2026-12-11" }, ctx, deps());
    expect(r).toEqual({ content: [{ type: "text", text: '{"ok":1}' }] });
    expect(insertedLogs()).toEqual([
      { user_id: DONO, client_id: "claude", tool: "contas_do_dia", params: { data: "2026-12-11" }, status: "ok", duration_ms: 0 },
    ]);
  });

  it("limite por minuto atingido → recusa sem rodar a ferramenta e registra rate_limited", async () => {
    db._tableResults.mcp_call_log = [
      { data: null, error: null, count: LIMITES.porMinuto } as never,
      { data: null, error: null, count: LIMITES.porMinuto } as never,
      { data: null, error: null },
    ];
    const run = vi.fn();
    const r = await runTool(fakeTool(run), {}, ctx, deps());
    expect(r).toMatchObject({ isError: true });
    expect((r as { content: { text: string }[] }).content[0].text).toMatch(/Limite de uso/);
    expect(run).not.toHaveBeenCalled();
    expect(insertedLogs()[0].status).toBe("rate_limited");
  });

  it("falha ao registrar a chamada → nenhum dado é devolvido (fail closed)", async () => {
    db._tableResults.mcp_call_log = [
      { data: null, error: null, count: 0 } as never,
      { data: null, error: null, count: 0 } as never,
      { data: null, error: { message: "rls" } },
    ];
    const r = await runTool(fakeTool(async () => ({ segredo: "dados" })), {}, ctx, deps());
    expect(r).toMatchObject({ isError: true });
    expect(JSON.stringify(r)).not.toContain("segredo");
  });

  it("erro na ferramenta → mensagem genérica e log com status error", async () => {
    const r = await runTool(fakeTool(async () => { throw new Error("detalhe interno"); }), {}, ctx, deps());
    expect(JSON.stringify(r)).not.toContain("detalhe interno");
    expect(insertedLogs()[0].status).toBe("error");
  });

  it("parâmetros fora do formato não vão para o log", async () => {
    await runTool(fakeTool(async () => ({})), { data: "2026-12-11", cpf: { x: 1 }, mes: 12 }, ctx, deps());
    expect(insertedLogs()[0].params).toEqual({ data: "2026-12-11", mes: 12 });
  });
});

describe("registerTools", () => {
  it("registra 11 de leitura (somente leitura) e 6 de escrita (não somente leitura); nenhuma confirma", () => {
    const registerTool = vi.fn();
    registerTools({ registerTool }, deps());
    expect(registerTool.mock.calls.map((c) => c[0])).toEqual([
      "contas_do_dia", "resumo_do_mes", "mensalidades_do_mes", "alunos_ativos", "turmas", "aulas_da_turma",
      "lancamentos", "categorias_gasto", "ficha_aluno", "repasse_professores", "pendencias_cadastro",
      "preparar_baixa_mensalidades", "preparar_registro_aula", "preparar_baixa_lancamentos", "preparar_lancamento",
      "preparar_grade_turma", "preparar_troca_turma",
    ]);
    expect(registerTool.mock.calls.some((c) => String(c[0]).startsWith("confirmar"))).toBe(false);
    for (const c of registerTool.mock.calls.slice(0, 11)) {
      expect(c[1].annotations).toEqual({ readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false });
    }
    for (const c of registerTool.mock.calls.slice(11)) {
      expect(c[1].annotations).toEqual({ readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false });
    }
    expect(READ_TOOLS.every((t) => t.kind === "read")).toBe(true);
    expect(WRITE_TOOLS.every((t) => t.kind === "write")).toBe(true);
  });

  it("log de escrita guarda só a quantidade de ids, a data e o código — nunca os ids", async () => {
    await runTool(fakeTool(async () => ({})), { ids: ["a", "b", "c"], pago_em: "2026-12-16" }, ctx, deps());
    expect(insertedLogs()[0].params).toEqual({ qtd_ids: 3, pago_em: "2026-12-16" });
  });

  it("AvisoError do banco vira a mensagem para o usuário", async () => {
    const r = await runTool(fakeTool(async () => { throw new AvisoError("este código já foi usado; nada foi alterado de novo."); }), {}, ctx, deps());
    expect(r).toMatchObject({ isError: true, content: [{ text: "este código já foi usado; nada foi alterado de novo." }] });
  });
});

describe("limite por IP", () => {
  it(`permite ${MAX_POR_IP} requisições por minuto por IP e bloqueia a seguinte`, () => {
    _resetIpLimiter();
    for (let i = 0; i < MAX_POR_IP; i++) expect(ipAllowed("1.2.3.4", 10_000)).toBe(true);
    expect(ipAllowed("1.2.3.4", 10_000)).toBe(false);
    expect(ipAllowed("5.6.7.8", 10_000)).toBe(true);
    expect(ipAllowed("1.2.3.4", 10_000 + 60_001)).toBe(true);
  });
});
