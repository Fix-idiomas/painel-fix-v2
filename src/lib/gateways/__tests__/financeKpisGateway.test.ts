import { describe, it, expect, vi, beforeEach } from "vitest";

// financeKpisGateway importa supabaseClient (lança sem env) e os sub-gateways.
// Mockamos tudo: getCombinedRevenueKpis só combina listPayments + listOtherRevenues.
const rpc = vi.fn();
vi.mock("@/lib/supabaseClient", () => ({ supabase: { rpc } }));

const listPayments = vi.fn();
const listOtherRevenues = vi.fn();
vi.mock("../paymentGateway", () => ({ paymentGateway: { listPayments } }));
vi.mock("../otherRevenueGateway", () => ({ otherRevenueGateway: { listOtherRevenues } }));

const { financeKpisGateway } = await import("../financeKpisGateway");

beforeEach(() => {
  vi.clearAllMocks();
});

describe("financeKpisGateway.getCombinedRevenueKpis", () => {
  it("retorna as chaves canônicas em inglês (contrato que /relatorios e /painel consomem)", async () => {
    listPayments.mockResolvedValue({ rows: [] });
    listOtherRevenues.mockResolvedValue({ rows: [] });
    const kpis = await financeKpisGateway.getCombinedRevenueKpis({ ym: "2026-07" });
    expect(Object.keys(kpis).sort()).toEqual(["overdue", "received", "total", "upcoming"]);
  });

  it("classifica received/overdue/upcoming por status e vencimento; total = soma", async () => {
    // Datas fixas nos extremos → comparação contra 'today' é determinística.
    listPayments.mockResolvedValue({
      rows: [
        { amount: 100, status: "paid", due_date: "2026-07-05" },
        { amount: 50, status: "pending", due_date: "2000-01-01" }, // muito atrasado
        { amount: 30, status: "pending", due_date: "2999-01-01" }, // muito futuro
        { amount: 999, status: "canceled", due_date: "2026-07-05" }, // ignorado
      ],
    });
    listOtherRevenues.mockResolvedValue({
      rows: [{ amount: 20, status: "paid", due_date: "2026-07-10" }],
    });

    const kpis = await financeKpisGateway.getCombinedRevenueKpis({ ym: "2026-07" });
    expect(kpis.received).toBe(120); // 100 + 20 (paid)
    expect(kpis.overdue).toBe(50); // pending + vencido
    expect(kpis.upcoming).toBe(30); // pending + a vencer
    expect(kpis.total).toBe(200); // 120 + 50 + 30 (cancelado fora)
  });

  it("combina mensalidades e outras receitas; tolera rows ausente", async () => {
    listPayments.mockResolvedValue({}); // sem rows
    listOtherRevenues.mockResolvedValue({ rows: [{ amount: 75, status: "paid", due_date: "2026-07-01" }] });
    const kpis = await financeKpisGateway.getCombinedRevenueKpis({ ym: "2026-07" });
    expect(kpis.received).toBe(75);
    expect(kpis.total).toBe(75);
  });
});

describe("financeKpisGateway.getMonthlySummary", () => {
  it("chama a RPC fin_resumo_mes via GET com ano/mês do ym e sem pendentes", async () => {
    const resumo = { mes: 12, ano: 2026, saldo: { realizado: 1, previsto: 2 } };
    rpc.mockResolvedValue({ data: resumo, error: null });
    const r = await financeKpisGateway.getMonthlySummary({ ym: "2026-12" });
    expect(r).toBe(resumo);
    expect(rpc).toHaveBeenCalledWith(
      "fin_resumo_mes",
      { p_ano: 2026, p_mes: 12, p_pendentes: false },
      { get: true }
    );
  });

  it("não engole erro do banco (RLS/permissão)", async () => {
    rpc.mockResolvedValue({ data: null, error: { message: "permission denied", code: "42501" } });
    await expect(financeKpisGateway.getMonthlySummary({ ym: "2026-12" })).rejects.toThrow();
  });
});
