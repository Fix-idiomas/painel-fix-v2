// alunos_ativos(): alunos com status "ativo". Só nome, mensalidade, dia de
// vencimento e nome do pagador — NUNCA CPF, e-mail, endereço, nascimento ou foto.
import { check, money } from "../format";
import { alunosAtivosInput } from "../schemas";
import type { Db } from "./common";

type StudentRow = { name: string | null; monthly_value: number | null; due_day: number | null; payer_id: string | null };
type PayerRow = { id: string; name: string | null };

export async function alunosAtivos(db: Db, rawArgs: Record<string, never> = {}) {
  alunosAtivosInput.parse(rawArgs ?? {});

  const sRes = await db
    .from("students")
    .select("name, monthly_value, due_day, payer_id")
    .eq("status", "ativo")
    .order("name", { ascending: true });
  const students = check<StudentRow[]>(sRes, "alunos");

  const payerIds = [...new Set(students.map((s) => s.payer_id).filter(Boolean))] as string[];
  const payerName = new Map<string, string>();
  if (payerIds.length > 0) {
    const pRes = await db.from("payers").select("id, name").in("id", payerIds);
    for (const p of check<PayerRow[]>(pRes, "pagadores")) {
      if (p?.id) payerName.set(p.id, p.name ?? "");
    }
  }

  return {
    quantidade: students.length,
    alunos: students.map((s) => ({
      nome: s.name ?? "(sem nome)",
      mensalidade: s.monthly_value == null ? null : money(s.monthly_value),
      dia_vencimento: s.due_day ?? null,
      pagador: (s.payer_id && payerName.get(s.payer_id)) || null,
    })),
  };
}
