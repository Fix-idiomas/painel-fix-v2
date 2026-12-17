import { describe, it, expect, beforeEach } from "vitest";
import { createSupabaseMock, type SupabaseMock } from "@/lib/gateways/__tests__/supabaseMock";
import { contasDoDia } from "../tools/contasDoDia";
import { resumoDoMes } from "../tools/resumoDoMes";
import { mensalidadesDoMes } from "../tools/mensalidadesDoMes";
import { alunosAtivos } from "../tools/alunosAtivos";
import { contasDoDiaInput, resumoDoMesInput, alunosAtivosInput, resolveMonth } from "../schemas";

let db: SupabaseMock;
const TODAY = "2026-12-11";

const calls = (table: string, method: string) => db._calls.filter((c) => c.table === table && c.method === method);
const selectedCols = (table: string) => calls(table, "select").map((c) => String(c.args[0])).join(",");

beforeEach(() => {
  db = createSupabaseMock();
  db._result = { data: [], error: null };
  db._tableResults = {};
  db._consumed = {};
  db._calls = [];
});

describe("schemas", () => {
  it("aceita data válida e recusa formato errado, data inexistente e campos extras", () => {
    expect(contasDoDiaInput.parse({ data: "2026-12-11" })).toEqual({ data: "2026-12-11" });
    expect(() => contasDoDiaInput.parse({ data: "11/12/2026" })).toThrow();
    expect(() => contasDoDiaInput.parse({ data: "2026-02-30" })).toThrow();
    expect(() => contasDoDiaInput.parse({ data: "2026-12-11", tenant_id: "x" })).toThrow();
    expect(() => alunosAtivosInput.parse({ qualquer: 1 })).toThrow();
  });

  it("valida mês 1–12 e ano 2020–2100", () => {
    expect(resumoDoMesInput.parse({ mes: 12, ano: 2026 })).toEqual({ mes: 12, ano: 2026 });
    expect(() => resumoDoMesInput.parse({ mes: 13, ano: 2026 })).toThrow();
    expect(() => resumoDoMesInput.parse({ mes: 1, ano: 1999 })).toThrow();
    expect(() => resumoDoMesInput.parse({ mes: "12" })).toThrow();
  });

  it("resolveMonth usa o mês atual por padrão e vira o ano em dezembro", () => {
    expect(resolveMonth({}, TODAY)).toMatchObject({ mes: 12, ano: 2026, inicio: "2026-12-01", proximo: "2027-01-01" });
    expect(resolveMonth({ mes: 3, ano: 2026 }, TODAY)).toMatchObject({ inicio: "2026-03-01", proximo: "2026-04-01" });
  });
});

describe("contas_do_dia", () => {
  it("separa a pagar e a receber, com status, totais e sem cancelados", async () => {
    db._tableResults.expense_entries = [
      {
        data: [
          { title_snapshot: "Aluguel", category: "Imóvel", cost_center: "PJ", amount: 3000, status: "paid", due_date: TODAY, paid_at: "2026-12-11T13:00:00Z" },
          { title_snapshot: "Luz", category: "Contas", cost_center: "PJ", amount: 250.5, status: "pending", due_date: TODAY, paid_at: null },
        ],
        error: null,
      },
      { data: null, error: null, count: 10 } as never, // gastos do mês já gerados
    ];
    db._tableResults.payments = {
      data: [{ student_name_snapshot: "Ana", payer_name_snapshot: "Mãe da Ana", amount: 500, status: "pending", due_date: TODAY, paid_at: null }],
      error: null,
    };
    db._tableResults.other_revenues = { data: [], error: null };

    const r = await contasDoDia(db, { data: TODAY }, TODAY);

    expect(r.a_pagar).toMatchObject({ quantidade: 2, total: 3250.5, total_pago: 3000, total_pendente: 250.5 });
    expect(r.a_pagar.itens[0]).toEqual({ descricao: "Aluguel", categoria: "Imóvel", centro_de_custo: "PJ", valor: 3000, status: "pago", pago_em: "2026-12-11" });
    expect(r.a_pagar.itens[1].status).toBe("pendente");
    expect(r.a_receber).toMatchObject({ quantidade: 1, total: 500, total_recebido: 0, total_pendente: 500 });
    expect(r.a_receber.mensalidades[0]).toEqual({ aluno: "Ana", pagador: "Mãe da Ana", valor: 500, status: "pendente", pago_em: null });
    expect(r.avisos).toEqual([]);

    for (const t of ["expense_entries", "payments", "other_revenues"]) {
      expect(calls(t, "neq")[0].args).toEqual(["status", "canceled"]);
      expect(calls(t, "eq")[0].args).toEqual(["due_date", TODAY]);
    }
  });

  it("usa hoje quando a data é omitida e marca pendência vencida como atrasada", async () => {
    db._tableResults.expense_entries = [
      { data: [{ title_snapshot: "Internet", category: null, cost_center: null, amount: 100, status: "pending", due_date: "2026-12-05", paid_at: null }], error: null },
      { data: null, error: null, count: 3 } as never,
    ];
    const r = await contasDoDia(db, {}, TODAY);
    expect(r.data).toBe(TODAY);
    expect(r.a_pagar.itens[0].status).toBe("atrasado");
  });

  it("avisa quando os gastos recorrentes do mês ainda não foram gerados", async () => {
    db._tableResults.expense_entries = [
      { data: [], error: null },
      { data: null, error: null, count: 0 } as never,
    ];
    db._tableResults.expense_templates = { data: null, error: null, count: 7 } as never;
    const r = await contasDoDia(db, { data: TODAY }, TODAY);
    expect(r.avisos[0]).toMatch(/12\/2026 ainda não foram gerados \(7 modelo/);
  });

  it("não expõe o detalhe do erro do banco", async () => {
    db._tableResults.payments = { data: null, error: { message: "relation secreta xyz" } };
    await expect(contasDoDia(db, { data: TODAY }, TODAY)).rejects.toThrow("Falha ao consultar mensalidades.");
  });
});

describe("resumo_do_mes", () => {
  it("usa a RPC fin_resumo_mes (regra única no banco) via GET, com pendentes", async () => {
    const resumo = { mes: 12, ano: 2026, saldo: { realizado: 2000, previsto: 8227.49 }, avisos: [] };
    db._rpcResults.fin_resumo_mes = { data: resumo, error: null };

    const r = await resumoDoMes(db, { mes: 12, ano: 2026 }, TODAY);

    expect(r).toEqual(resumo);
    expect(db.rpc).toHaveBeenCalledWith("fin_resumo_mes", { p_ano: 2026, p_mes: 12, p_pendentes: true }, { get: true });
  });

  it("sem parâmetros usa o mês de hoje (fuso SP)", async () => {
    db._rpcResults.fin_resumo_mes = { data: {}, error: null };
    await resumoDoMes(db, {}, TODAY);
    expect(db.rpc).toHaveBeenCalledWith("fin_resumo_mes", { p_ano: 2026, p_mes: 12, p_pendentes: true }, { get: true });
  });

  it("erro do banco vira mensagem genérica (detalhe só no log do servidor)", async () => {
    db._rpcResults.fin_resumo_mes = { data: null, error: { message: "permission denied for function fin_resumo_mes" } };
    await expect(resumoDoMes(db, { mes: 12, ano: 2026 }, TODAY)).rejects.toThrow("Falha ao consultar resumo do mês.");
  });
});

describe("mensalidades_do_mes", () => {
  it("filtra pelo mês de competência e conta pagas, pendentes e atrasadas", async () => {
    db._tableResults.payments = {
      data: [
        { student_name_snapshot: "Ana", payer_name_snapshot: "P1", amount: 500, status: "paid", due_date: "2026-12-10", paid_at: "2026-12-09T23:30:00Z" },
        { student_name_snapshot: "Bia", payer_name_snapshot: "P2", amount: 400, status: "pending", due_date: "2026-12-08", paid_at: null },
        { student_name_snapshot: "Caio", payer_name_snapshot: null, amount: 300, status: "pending", due_date: "2026-12-15", paid_at: null },
      ],
      error: null,
    };
    const r = await mensalidadesDoMes(db, { mes: 12, ano: 2026 }, TODAY);
    expect(calls("payments", "eq")[0].args).toEqual(["competence_month", "2026-12-01"]);
    expect(r.totais).toEqual({ quantidade: 3, previsto: 1200, pago: 500, pendente: 700, atrasado: 400, qtd_pagas: 1, qtd_pendentes: 1, qtd_atrasadas: 1 });
    // 23:30 UTC de 09/12 = 20:30 em SP → pago_em 2026-12-09
    expect(r.mensalidades[0]).toEqual({ aluno: "Ana", pagador: "P1", valor: 500, vencimento: "2026-12-10", status: "pago", pago_em: "2026-12-09" });
  });
});

describe("alunos_ativos", () => {
  it("lista só ativos, com pagador, e nunca pede CPF, e-mail, endereço ou nascimento", async () => {
    db._tableResults.students = {
      data: [
        { name: "Ana", monthly_value: 500, due_day: 10, payer_id: "p1" },
        { name: "Bia", monthly_value: null, due_day: null, payer_id: null },
      ],
      error: null,
    };
    db._tableResults.payers = { data: [{ id: "p1", name: "Mãe da Ana" }], error: null };

    const r = await alunosAtivos(db);

    expect(calls("students", "eq")[0].args).toEqual(["status", "ativo"]);
    expect(r).toEqual({
      quantidade: 2,
      alunos: [
        { nome: "Ana", mensalidade: 500, dia_vencimento: 10, pagador: "Mãe da Ana" },
        { nome: "Bia", mensalidade: null, dia_vencimento: null, pagador: null },
      ],
    });
    const cols = selectedCols("students") + "," + selectedCols("payers");
    for (const proibido of ["cpf", "email", "endereco", "birth_date", "photo_url"]) {
      expect(cols).not.toContain(proibido);
    }
  });
});
