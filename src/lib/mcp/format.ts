// Formatação das respostas das ferramentas MCP: só os campos necessários,
// status em português, valores arredondados a centavos.
import { todaySP } from "@/lib/tz";

export type StatusPt = "pago" | "pendente" | "atrasado" | "cancelado";

export function money(n: unknown): number {
  return Math.round(Number(n || 0) * 100) / 100;
}

export function statusPt(status: string | null | undefined, dueDate: string | null | undefined, today: string): StatusPt {
  if (status === "paid") return "pago";
  if (status === "canceled") return "cancelado";
  return dueDate && dueDate < today ? "atrasado" : "pendente";
}

// paid_at é timestamptz → data do pagamento no fuso de SP.
export function dataPagamento(paidAt: string | null | undefined): string | null {
  return paidAt ? todaySP(paidAt) : null;
}

export type Agregado = {
  quantidade: number;
  previsto: number;
  realizado: number;
  pendente: number;
  atrasado: number;
};

// Soma linhas NÃO canceladas (o chamador já filtra canceladas na consulta).
export function agregar(rows: Array<{ amount: unknown; status: string; due_date: string | null }>, today: string): Agregado {
  const a: Agregado = { quantidade: 0, previsto: 0, realizado: 0, pendente: 0, atrasado: 0 };
  for (const r of rows) {
    if (r.status === "canceled") continue;
    const v = Number(r.amount || 0);
    a.quantidade += 1;
    a.previsto += v;
    if (r.status === "paid") a.realizado += v;
    else {
      a.pendente += v;
      if (r.due_date && r.due_date < today) a.atrasado += v;
    }
  }
  return {
    quantidade: a.quantidade,
    previsto: money(a.previsto),
    realizado: money(a.realizado),
    pendente: money(a.pendente),
    atrasado: money(a.atrasado),
  };
}

export function somar(...ags: Agregado[]): Agregado {
  const out: Agregado = { quantidade: 0, previsto: 0, realizado: 0, pendente: 0, atrasado: 0 };
  for (const a of ags) {
    out.quantidade += a.quantidade;
    out.previsto += a.previsto;
    out.realizado += a.realizado;
    out.pendente += a.pendente;
    out.atrasado += a.atrasado;
  }
  return {
    quantidade: out.quantidade,
    previsto: money(out.previsto),
    realizado: money(out.realizado),
    pendente: money(out.pendente),
    atrasado: money(out.atrasado),
  };
}

// Erro genérico para o cliente; o detalhe fica só no log do servidor.
export class ConsultaError extends Error {}

export function check<T>(res: { data: T | null; error: unknown }, oQue: string): T {
  if (res.error) {
    const msg = (res.error as { message?: string })?.message ?? String(res.error);
    console.error(`[mcp] falha ao consultar ${oQue}:`, msg);
    throw new ConsultaError(`Falha ao consultar ${oQue}.`);
  }
  return (res.data ?? ([] as unknown)) as T;
}

// Mensagem destinada ao usuário, vinda das funções de escrita do banco
// (errcode P0001 com texto "MCP: ..."). Só essas passam adiante; qualquer outro
// erro do banco continua virando mensagem genérica.
export class AvisoError extends Error {}

export function checkEscrita<T>(res: { data: T | null; error: unknown }, oQue: string): T {
  const err = res.error as { code?: string; message?: string } | null;
  if (err && err.code === "P0001" && typeof err.message === "string" && err.message.startsWith("MCP: ")) {
    throw new AvisoError(err.message.slice(5));
  }
  return check(res, oQue);
}
