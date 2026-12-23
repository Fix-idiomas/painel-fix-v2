import { describe, it, expect, beforeEach } from "vitest";
import { createSupabaseMock, type SupabaseMock } from "@/lib/gateways/__tests__/supabaseMock";
import { contasDoDia } from "../tools/contasDoDia";
import { resumoDoMes } from "../tools/resumoDoMes";
import { mensalidadesDoMes } from "../tools/mensalidadesDoMes";
import { alunosAtivos } from "../tools/alunosAtivos";
import { prepararBaixaMensalidades } from "../tools/baixaMensalidades";
import { turmas, aulasDaTurma, prepararRegistroAula } from "../tools/aulas";
import { lancamentos, categoriasGasto, prepararBaixaLancamentos, prepararLancamento } from "../tools/lancamentos";
import { fichaAluno, repasseProfessores, pendenciasCadastro } from "../tools/administrativo";
import { prepararGradeTurma, prepararTrocaTurma } from "../tools/turmasEscrita";
import { AvisoError } from "../format";
import { contasDoDiaInput, resumoDoMesInput, alunosAtivosInput, resolveMonth } from "../schemas";

let db: SupabaseMock;
const TODAY = "2026-12-11";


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
  const vazio = { gastos: [], mensalidades: [], outras_receitas: [], gastos_no_mes: 10, modelos_ativos: 5 };

  it("usa a RPC mcp_contas_do_dia via GET e separa a pagar e a receber, com status e totais", async () => {
    db._rpcResults.mcp_contas_do_dia = {
      data: {
        ...vazio,
        gastos: [
          { title_snapshot: "Aluguel", category: "Imóvel", cost_center: "PJ", amount: 3000, status: "paid", due_date: TODAY, paid_at: "2026-12-11T13:00:00Z" },
          { title_snapshot: "Luz", category: "Contas", cost_center: "PJ", amount: 250.5, status: "pending", due_date: TODAY, paid_at: null },
        ],
        mensalidades: [{ student_name_snapshot: "Ana", payer_name_snapshot: "Mãe da Ana", amount: 500, status: "pending", due_date: TODAY, paid_at: null }],
      },
      error: null,
    };

    const r = await contasDoDia(db, { data: TODAY }, TODAY);

    expect(db.rpc).toHaveBeenCalledWith("mcp_contas_do_dia", { p_data: TODAY }, { get: true });
    expect(db.from).not.toHaveBeenCalled();
    expect(r.a_pagar).toMatchObject({ quantidade: 2, total: 3250.5, total_pago: 3000, total_pendente: 250.5 });
    expect(r.a_pagar.itens[0]).toEqual({ id: null, descricao: "Aluguel", categoria: "Imóvel", centro_de_custo: "PJ", valor: 3000, status: "pago", pago_em: "2026-12-11" });
    expect(r.a_pagar.itens[1].status).toBe("pendente");
    expect(r.a_receber).toMatchObject({ quantidade: 1, total: 500, total_recebido: 0, total_pendente: 500 });
    expect(r.a_receber.mensalidades[0]).toEqual({ id: null, aluno: "Ana", pagador: "Mãe da Ana", valor: 500, status: "pendente", pago_em: null });
    expect(r.avisos).toEqual([]);
  });

  it("usa hoje quando a data é omitida e marca pendência vencida como atrasada", async () => {
    db._rpcResults.mcp_contas_do_dia = {
      data: { ...vazio, gastos: [{ title_snapshot: "Internet", category: null, cost_center: null, amount: 100, status: "pending", due_date: "2026-12-05", paid_at: null }] },
      error: null,
    };
    const r = await contasDoDia(db, {}, TODAY);
    expect(db.rpc).toHaveBeenCalledWith("mcp_contas_do_dia", { p_data: TODAY }, { get: true });
    expect(r.data).toBe(TODAY);
    expect(r.a_pagar.itens[0].status).toBe("atrasado");
  });

  it("avisa quando os gastos recorrentes do mês ainda não foram gerados", async () => {
    db._rpcResults.mcp_contas_do_dia = { data: { ...vazio, gastos_no_mes: 0, modelos_ativos: 7 }, error: null };
    const r = await contasDoDia(db, { data: TODAY }, TODAY);
    expect(r.avisos[0]).toMatch(/12\/2026 ainda não foram gerados \(7 modelo/);
  });

  it("não expõe o detalhe do erro do banco", async () => {
    db._rpcResults.mcp_contas_do_dia = { data: null, error: { message: "relation secreta xyz" } };
    await expect(contasDoDia(db, { data: TODAY }, TODAY)).rejects.toThrow("Falha ao consultar contas do dia.");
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
  it("usa a RPC mcp_mensalidades_do_mes e conta pagas, pendentes e atrasadas", async () => {
    db._rpcResults.mcp_mensalidades_do_mes = {
      data: [
        { id: "11111111-1111-4111-8111-111111111111", student_name_snapshot: "Ana", payer_name_snapshot: "P1", amount: 500, status: "paid", due_date: "2026-12-10", paid_at: "2026-12-09T23:30:00Z" },
        { student_name_snapshot: "Bia", payer_name_snapshot: "P2", amount: 400, status: "pending", due_date: "2026-12-08", paid_at: null },
        { student_name_snapshot: "Caio", payer_name_snapshot: null, amount: 300, status: "pending", due_date: "2026-12-15", paid_at: null },
      ],
      error: null,
    };
    const r = await mensalidadesDoMes(db, { mes: 12, ano: 2026 }, TODAY);
    expect(db.rpc).toHaveBeenCalledWith("mcp_mensalidades_do_mes", { p_ano: 2026, p_mes: 12 }, { get: true });
    expect(db.from).not.toHaveBeenCalled();
    expect(r.totais).toEqual({ quantidade: 3, previsto: 1200, pago: 500, pendente: 700, atrasado: 400, qtd_pagas: 1, qtd_pendentes: 1, qtd_atrasadas: 1 });
    // 23:30 UTC de 09/12 = 20:30 em SP → pago_em 2026-12-09
    expect(r.mensalidades[0]).toEqual({ id: "11111111-1111-4111-8111-111111111111", aluno: "Ana", pagador: "P1", valor: 500, vencimento: "2026-12-10", status: "pago", pago_em: "2026-12-09" });
  });
});

describe("alunos_ativos", () => {
  it("usa a RPC mcp_alunos_ativos (colunas mínimas escolhidas no banco)", async () => {
    db._rpcResults.mcp_alunos_ativos = {
      data: [
        { name: "Ana", monthly_value: 500, due_day: 10, payer_name: "Mãe da Ana" },
        { name: "Bia", monthly_value: null, due_day: null, payer_name: null },
      ],
      error: null,
    };

    const r = await alunosAtivos(db);

    expect(db.rpc).toHaveBeenCalledWith("mcp_alunos_ativos", {}, { get: true });
    expect(db.from).not.toHaveBeenCalled();
    expect(r).toEqual({
      quantidade: 2,
      alunos: [
        { nome: "Ana", mensalidade: 500, dia_vencimento: 10, pagador: "Mãe da Ana" },
        { nome: "Bia", mensalidade: null, dia_vencimento: null, pagador: null },
      ],
    });
  });
});

describe("preparar_baixa_mensalidades (a confirmação é no site)", () => {
  const ID1 = "11111111-1111-4111-8111-111111111111";
  const ID2 = "22222222-2222-4222-8222-222222222222";
  const COD = "33333333-3333-4333-8333-333333333333";

  it("chama a RPC via POST e devolve o LINK de confirmação no site, nunca o código solto", async () => {
    db._rpcResults.mcp_baixa_mensalidades_preparar = {
      data: {
        codigo_confirmacao: COD, expira_em: "2026-12-17T22:30:00Z", pago_em: "2026-12-16", quantidade: 2, total: 900,
        mensalidades: [{ id: ID1, aluno: "Ana", valor: 500 }, { id: ID2, aluno: "João", valor: 400 }],
        ignoradas: [], nao_encontradas: 0,
      },
      error: null,
    };
    const r = await prepararBaixaMensalidades(db, { ids: [ID1, ID2], pago_em: "2026-12-16" });
    expect(db.rpc).toHaveBeenCalledWith("mcp_baixa_mensalidades_preparar", { p_ids: [ID1, ID2], p_pago_em: "2026-12-16" });
    expect(r).toMatchObject({ link_confirmacao: `https://fixdash.com.br/mcp/confirmar/${COD}`, quantidade: 2, total: 900 });
    expect(r).not.toHaveProperty("codigo_confirmacao");
    expect(r.proximo_passo).toMatch(/NADA FOI ALTERADO/);
    expect(r.proximo_passo).toMatch(/não consegue confirmar/);
  });

  it("sem data manda null; sem pendentes não há link", async () => {
    db._rpcResults.mcp_baixa_mensalidades_preparar = { data: { quantidade: 0, total: 0, mensalidades: [], ignoradas: [], nao_encontradas: 1 }, error: null };
    const r = await prepararBaixaMensalidades(db, { ids: [ID1] });
    expect(db.rpc).toHaveBeenCalledWith("mcp_baixa_mensalidades_preparar", { p_ids: [ID1], p_pago_em: null });
    expect(r.link_confirmacao).toBeNull();
    expect(r.proximo_passo).toMatch(/nada a confirmar/);
  });

  it("recusa parâmetros inválidos antes de chamar o banco", async () => {
    await expect(prepararBaixaMensalidades(db, { ids: [] })).rejects.toThrow();
    await expect(prepararBaixaMensalidades(db, { ids: ["nao-e-uuid"] })).rejects.toThrow();
    await expect(prepararBaixaMensalidades(db, { ids: Array(51).fill(ID1) })).rejects.toThrow();
    await expect(prepararBaixaMensalidades(db, { ids: [ID1], tenant_id: "x" } as never)).rejects.toThrow();
    expect(db.rpc).not.toHaveBeenCalled();
  });

  it("mensagens \"MCP: ...\" do banco chegam ao usuário; outros erros ficam genéricos", async () => {
    db._rpcResults.mcp_baixa_mensalidades_preparar = { data: null, error: { code: "P0001", message: "MCP: a data do pagamento não pode ser futura." } };
    await expect(prepararBaixaMensalidades(db, { ids: [ID1] })).rejects.toBeInstanceOf(AvisoError);
    await expect(prepararBaixaMensalidades(db, { ids: [ID1] })).rejects.toThrow("a data do pagamento não pode ser futura.");

    db._rpcResults.mcp_baixa_mensalidades_preparar = { data: null, error: { code: "42501", message: "permission denied for table payments" } };
    await expect(prepararBaixaMensalidades(db, { ids: [ID1] })).rejects.toThrow("Falha ao consultar mensalidades para baixa.");
  });
});

describe("pedagógico: turmas, aulas e preparar registro de aula", () => {
  const T = "44444444-4444-4444-8444-444444444444";
  const A = "55555555-5555-4555-8555-555555555555";
  const COD = "66666666-6666-4666-8666-666666666666";

  it("turmas e aulas_da_turma usam RPCs de leitura via GET", async () => {
    db._rpcResults.mcp_turmas = { data: [{ id: T, nome: "Turma A", alunos: [] }], error: null };
    db._rpcResults.mcp_aulas_da_turma = { data: [{ id: "s1", conteudo: "simple present" }], error: null };
    expect(await turmas(db)).toMatchObject({ quantidade: 1 });
    expect(db.rpc).toHaveBeenCalledWith("mcp_turmas", {}, { get: true });
    expect(await aulasDaTurma(db, { turma_id: T })).toMatchObject({ quantidade: 1 });
    expect(db.rpc).toHaveBeenCalledWith("mcp_aulas_da_turma", { p_turma: T, p_limite: 10 }, { get: true });
    expect(db.from).not.toHaveBeenCalled();
  });

  it("preparar_registro_aula chama a RPC (POST) e devolve link, sem o código solto", async () => {
    db._rpcResults.mcp_registro_aula_preparar = {
      data: { turma: "Turma A", data: "2026-12-17", hora: "14:00", duracao_horas: 0.5, presencas: [], avisos: [], codigo_confirmacao: COD, expira_em: "x" },
      error: null,
    };
    const r = await prepararRegistroAula(db, {
      turma_id: T, data: "2026-12-17", conteudo: "future tense",
      presencas: [{ aluno_id: A, presente: false, observacao: "avisou" }],
    });
    expect(db.rpc).toHaveBeenCalledWith("mcp_registro_aula_preparar", {
      p_turma: T, p_data: "2026-12-17", p_hora: null, p_duracao_horas: null, p_conteudo: "future tense",
      p_presencas: [{ aluno_id: A, presente: false, observacao: "avisou" }],
    });
    expect(r).toMatchObject({ turma: "Turma A", link_confirmacao: `https://fixdash.com.br/mcp/confirmar/${COD}` });
    expect(r).not.toHaveProperty("codigo_confirmacao");
    expect(r.proximo_passo).toMatch(/NADA FOI REGISTRADO/);
  });

  it("recusa parâmetros inválidos antes do banco", async () => {
    await expect(prepararRegistroAula(db, { turma_id: "x", data: "2026-12-17" } as never)).rejects.toThrow();
    await expect(prepararRegistroAula(db, { turma_id: T, data: "17/12/2026" } as never)).rejects.toThrow();
    await expect(prepararRegistroAula(db, { turma_id: T, data: "2026-12-17", hora: "25:00" })).rejects.toThrow();
    await expect(prepararRegistroAula(db, { turma_id: T, data: "2026-12-17", duracao_horas: 0 })).rejects.toThrow();
    await expect(prepararRegistroAula(db, { turma_id: T, data: "2026-12-17", conteudo: "x".repeat(2001) })).rejects.toThrow();
    await expect(prepararRegistroAula(db, { turma_id: T, data: "2026-12-17", presencas: [{ aluno_id: A, presente: true, extra: 1 }] } as never)).rejects.toThrow();
    expect(db.rpc).not.toHaveBeenCalled();
  });

  it("mensagem MCP do banco chega ao usuário", async () => {
    db._rpcResults.mcp_registro_aula_preparar = { data: null, error: { code: "P0001", message: "MCP: a data da aula não pode ser futura." } };
    await expect(prepararRegistroAula(db, { turma_id: T, data: "2026-12-17" })).rejects.toThrow("a data da aula não pode ser futura.");
  });
});

describe("gastos e outras receitas", () => {
  const G = "77777777-7777-4777-8777-777777777777";
  const COD = "88888888-8888-4888-8888-888888888888";

  it("lancamentos e categorias_gasto usam RPCs de leitura via GET", async () => {
    db._rpcResults.mcp_lancamentos = { data: { quantidade: 1, itens: [{ id: G }] }, error: null };
    db._rpcResults.mcp_categorias_gasto = { data: ["TRANSPORTE"], error: null };
    expect(await lancamentos(db, { tipo: "gasto", situacao: "atrasados", de: "2025-09-01", ate: "2026-10-01" })).toMatchObject({ quantidade: 1 });
    expect(db.rpc).toHaveBeenCalledWith("mcp_lancamentos", { p_tipo: "gasto", p_de: "2025-09-01", p_ate: "2026-10-01", p_situacao: "atrasados" }, { get: true });
    expect(await categoriasGasto(db)).toEqual({ quantidade: 1, categorias: ["TRANSPORTE"] });
    expect(db.from).not.toHaveBeenCalled();
  });

  it("preparar_baixa_lancamentos: POST, link no lugar do código", async () => {
    db._rpcResults.mcp_baixa_lancamentos_preparar = { data: { codigo_confirmacao: COD, quantidade: 1, total: 50, lancamentos: [] }, error: null };
    const r = await prepararBaixaLancamentos(db, { tipo: "gasto", ids: [G] });
    expect(db.rpc).toHaveBeenCalledWith("mcp_baixa_lancamentos_preparar", { p_tipo: "gasto", p_ids: [G], p_pago_em: null });
    expect(r).toMatchObject({ link_confirmacao: `https://fixdash.com.br/mcp/confirmar/${COD}`, quantidade: 1 });
    expect(r).not.toHaveProperty("codigo_confirmacao");
    expect(String(r.proximo_passo)).toMatch(/NADA FOI ALTERADO/);
  });

  it("preparar_lancamento: POST com todos os campos; link no lugar do código", async () => {
    db._rpcResults.mcp_lancamento_preparar = { data: { codigo_confirmacao: COD, descricao: "Uber", valor: 37.5, avisos: [] }, error: null };
    const r = await prepararLancamento(db, { tipo: "gasto", descricao: "Uber", valor: 37.5, vencimento: "2026-12-17", categoria: "transporte", centro_custo: "PF" });
    expect(db.rpc).toHaveBeenCalledWith("mcp_lancamento_preparar", {
      p_tipo: "gasto", p_descricao: "Uber", p_valor: 37.5, p_vencimento: "2026-12-17",
      p_categoria: "transporte", p_centro_custo: "PF", p_pago_em: null, p_parcelas: 1,
    });
    expect(r).toMatchObject({ link_confirmacao: `https://fixdash.com.br/mcp/confirmar/${COD}` });
    expect(String(r.proximo_passo)).toMatch(/NADA FOI LANÇADO/);
  });

  it("preparar_lancamento parcelado: um único pedido com p_parcelas; 0 ou 49 recusados antes do banco", async () => {
    db._rpcResults.mcp_lancamento_preparar = { data: { codigo_confirmacao: COD, parcelas: 7, total: 2100 }, error: null };
    const r = await prepararLancamento(db, { tipo: "outra_receita", descricao: "Curso", valor: 300, vencimento: "2027-01-10", parcelas: 7 });
    expect(db.rpc).toHaveBeenCalledTimes(1);
    expect(db.rpc).toHaveBeenCalledWith("mcp_lancamento_preparar", expect.objectContaining({ p_parcelas: 7, p_valor: 300 }));
    expect(r).toMatchObject({ parcelas: 7, link_confirmacao: `https://fixdash.com.br/mcp/confirmar/${COD}` });
    db.rpc.mockClear();
    await expect(prepararLancamento(db, { tipo: "gasto", descricao: "x", valor: 1, vencimento: "2026-12-17", parcelas: 0 })).rejects.toThrow();
    await expect(prepararLancamento(db, { tipo: "gasto", descricao: "x", valor: 1, vencimento: "2026-12-17", parcelas: 49 })).rejects.toThrow();
    await expect(prepararLancamento(db, { tipo: "gasto", descricao: "x", valor: 1, vencimento: "2026-12-17", parcelas: 2.5 })).rejects.toThrow();
    expect(db.rpc).not.toHaveBeenCalled();
  });

  it("recusa parâmetros inválidos antes do banco", async () => {
    await expect(lancamentos(db, { tipo: "despesa" } as never)).rejects.toThrow();
    await expect(prepararBaixaLancamentos(db, { tipo: "gasto", ids: [] })).rejects.toThrow();
    await expect(prepararLancamento(db, { tipo: "gasto", descricao: "x", valor: 0, vencimento: "2026-12-17" })).rejects.toThrow();
    await expect(prepararLancamento(db, { tipo: "gasto", descricao: "", valor: 1, vencimento: "2026-12-17" })).rejects.toThrow();
    await expect(prepararLancamento(db, { tipo: "gasto", descricao: "x", valor: 1, vencimento: "2026-12-17", centro_custo: "XX" } as never)).rejects.toThrow();
    await expect(prepararLancamento(db, { tipo: "gasto", descricao: "x", valor: 2_000_000, vencimento: "2026-12-17" })).rejects.toThrow();
    expect(db.rpc).not.toHaveBeenCalled();
  });

  it("preparar_grade_turma: POST, link no lugar do código, valida a grade antes do banco", async () => {
    db._rpcResults.mcp_grade_turma_preparar = { data: { codigo_confirmacao: COD, turma: "KENNER", avisos: [] }, error: null };
    const grade = [{ dia_semana: 4, hora: "14:00", duracao_horas: 1 }];
    const r = await prepararGradeTurma(db, { turma_id: G, grade });
    expect(db.rpc).toHaveBeenCalledWith("mcp_grade_turma_preparar", { p_turma: G, p_grade: grade });
    expect(r).toMatchObject({ link_confirmacao: `https://fixdash.com.br/mcp/confirmar/${COD}`, turma: "KENNER" });
    expect(r).not.toHaveProperty("codigo_confirmacao");
    expect(String(r.proximo_passo)).toMatch(/NADA FOI ALTERADO/);
    db.rpc.mockClear();
    await expect(prepararGradeTurma(db, { turma_id: G, grade: [] })).rejects.toThrow();
    await expect(prepararGradeTurma(db, { turma_id: G, grade: [{ dia_semana: 7, hora: "14:00", duracao_horas: 1 }] })).rejects.toThrow();
    await expect(prepararGradeTurma(db, { turma_id: G, grade: [{ dia_semana: 1, hora: "25:00", duracao_horas: 1 }] })).rejects.toThrow();
    await expect(prepararGradeTurma(db, { turma_id: G, grade: [{ dia_semana: 1, hora: "10:00", duracao_horas: 0 }] })).rejects.toThrow();
    expect(db.rpc).not.toHaveBeenCalled();
  });

  it("preparar_troca_turma: origem opcional vira null; aviso do banco chega ao usuário", async () => {
    db._rpcResults.mcp_troca_turma_preparar = { data: { codigo_confirmacao: COD, aluno: "Fulano" }, error: null };
    const r = await prepararTrocaTurma(db, { aluno_id: G, turma_destino_id: COD });
    expect(db.rpc).toHaveBeenCalledWith("mcp_troca_turma_preparar", { p_aluno: G, p_turma_destino: COD, p_turma_origem: null });
    expect(r).toMatchObject({ link_confirmacao: `https://fixdash.com.br/mcp/confirmar/${COD}` });
    db._rpcResults.mcp_troca_turma_preparar = { data: null, error: { code: "P0001", message: "MCP: o aluno já está na turma de destino." } };
    await expect(prepararTrocaTurma(db, { aluno_id: G, turma_destino_id: COD, turma_origem_id: G })).rejects.toThrow(/já está na turma de destino/);
    await expect(prepararTrocaTurma(db, { aluno_id: "x" } as never)).rejects.toThrow();
  });

  it("leituras administrativas usam RPCs de leitura via GET", async () => {
    db._rpcResults.mcp_ficha_aluno = { data: { id: G, nome: "Fulano" }, error: null };
    db._rpcResults.mcp_repasse_professores = { data: { total_estimado: 45 }, error: null };
    db._rpcResults.mcp_pendencias_cadastro = { data: { total_pendencias: 0, pendencias: {} }, error: null };
    expect(await fichaAluno(db, { aluno: "  fulano " })).toEqual({ id: G, nome: "Fulano" });
    expect(db.rpc).toHaveBeenCalledWith("mcp_ficha_aluno", { p_aluno: "fulano" }, { get: true });
    expect(await repasseProfessores(db, { mes: 11, ano: 2026 })).toEqual({ total_estimado: 45 });
    expect(db.rpc).toHaveBeenCalledWith("mcp_repasse_professores", { p_ano: 2026, p_mes: 11 }, { get: true });
    await repasseProfessores(db);
    expect(db.rpc).toHaveBeenCalledWith("mcp_repasse_professores", { p_ano: null, p_mes: null }, { get: true });
    expect(await pendenciasCadastro(db)).toMatchObject({ total_pendencias: 0 });
    expect(db.rpc).toHaveBeenCalledWith("mcp_pendencias_cadastro", {}, { get: true });
    expect(db.from).not.toHaveBeenCalled();
  });

  it("leituras administrativas: valida antes do banco e repassa aviso do banco", async () => {
    await expect(fichaAluno(db, { aluno: "a" })).rejects.toThrow();
    await expect(fichaAluno(db, { aluno: "x", cpf: "1" } as never)).rejects.toThrow();
    await expect(repasseProfessores(db, { mes: 13 })).rejects.toThrow();
    await expect(pendenciasCadastro(db, { x: 1 } as never)).rejects.toThrow();
    expect(db.rpc).not.toHaveBeenCalled();
    db._rpcResults.mcp_ficha_aluno = { data: null, error: { code: "P0001", message: 'MCP: nenhum aluno encontrado com "zz".' } };
    await expect(fichaAluno(db, { aluno: "zz" })).rejects.toThrow(AvisoError);
  });

  it("mensagem MCP do banco (ex.: categoria inexistente) chega ao usuário", async () => {
    db._rpcResults.mcp_lancamento_preparar = { data: null, error: { code: "P0001", message: 'MCP: categoria "X" não existe. Use uma das categorias de gasto cadastradas.' } };
    await expect(prepararLancamento(db, { tipo: "gasto", descricao: "x", valor: 1, vencimento: "2026-12-17", categoria: "X" })).rejects.toThrow(/categoria "X" não existe/);
  });
});
