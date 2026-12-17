"use client";

// Confirmação, no site, de uma baixa de mensalidades PREPARADA pelo MCP (IA).
// A IA não consegue confirmar: o banco só aceita esta confirmação vinda da
// sessão do site. O link chega ao usuário pela IA: /mcp/confirmar/<código>.
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { AlertCircle, CheckCircle2, Clock, Loader2, ShieldCheck } from "lucide-react";
import { financeGateway } from "@/lib/financeGateway";

function money(v) {
  return (Number(v) || 0).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
}
function fmtBRDate(iso) {
  if (!iso) return "—";
  return String(iso).slice(0, 10).split("-").reverse().join("/");
}
function fmtHora(iso) {
  if (!iso) return "—";
  return new Date(iso).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit", timeZone: "America/Sao_Paulo" });
}
const STATUS_PT = { pending: "pendente", paid: "paga", canceled: "cancelada" };

export default function ConfirmarBaixaMcpPage() {
  const { codigo } = useParams();
  const [resumo, setResumo] = useState(null);
  const [erro, setErro] = useState("");
  const [carregando, setCarregando] = useState(true);
  const [enviando, setEnviando] = useState(false);
  const [resultado, setResultado] = useState(null);

  const carregar = useCallback(async () => {
    setCarregando(true);
    setErro("");
    try {
      setResumo(await financeGateway.getMcpBaixa(String(codigo || "")));
    } catch (e) {
      setErro(e?.message || "Não foi possível carregar a confirmação.");
    } finally {
      setCarregando(false);
    }
  }, [codigo]);

  useEffect(() => {
    carregar();
  }, [carregar]);

  async function confirmar() {
    setEnviando(true);
    setErro("");
    try {
      setResultado(await financeGateway.confirmMcpBaixa(String(codigo || "")));
    } catch (e) {
      setErro(e?.message || "Não foi possível confirmar a baixa.");
      carregar();
    } finally {
      setEnviando(false);
    }
  }

  const pendentes = (resumo?.mensalidades || []).filter((m) => m.status === "pending");
  const podeConfirmar = resumo?.estado === "pendente" && pendentes.length > 0 && !resultado;

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Confirmar baixa de mensalidades</h1>
        <p className="mt-1 flex items-center gap-1.5 text-sm text-[var(--p-text-muted)]">
          <ShieldCheck className="h-4 w-4" />
          Pedido preparado pelo assistente de IA. Nada foi alterado até você confirmar aqui.
        </p>
      </div>

      {erro && (
        <div className="flex items-start gap-2 rounded-lg border border-[var(--p-danger)]/30 bg-[var(--p-danger-50)] px-4 py-3 text-sm text-[var(--p-danger)]">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{erro}</span>
        </div>
      )}

      {carregando && !resumo && (
        <div className="flex items-center gap-2 text-sm text-[var(--p-text-muted)]">
          <Loader2 className="h-4 w-4 animate-spin" /> Carregando…
        </div>
      )}

      {resultado && (
        <div className="p-card space-y-3 p-5">
          <p className="flex items-center gap-2 font-semibold text-[var(--p-success)]">
            <CheckCircle2 className="h-5 w-5" />
            Baixa feita em {resultado.baixadas} {resultado.baixadas === 1 ? "mensalidade" : "mensalidades"} ·{" "}
            {money(resultado.total)} · pago em {fmtBRDate(resultado.pago_em)}
          </p>
          {resultado.ignoradas?.length > 0 && (
            <p className="text-sm text-[var(--p-text-muted)]">
              Ignoradas (deixaram de estar pendentes): {resultado.ignoradas.map((i) => i.aluno || i.id).join(", ")}
            </p>
          )}
          <Link href="/financeiro/mensalidades" className="p-btn p-btn-ghost inline-flex">
            Ver mensalidades
          </Link>
        </div>
      )}

      {resumo && !resultado && (
        <div className="p-card space-y-4 p-5">
          {resumo.estado === "usado" && (
            <p className="text-sm font-medium">
              Este pedido já foi confirmado às {fmtHora(resumo.usado_em)}. Nada a fazer.
            </p>
          )}
          {resumo.estado === "expirado" && (
            <p className="flex items-center gap-2 text-sm font-medium text-[var(--p-danger)]">
              <Clock className="h-4 w-4" />
              Este pedido expirou às {fmtHora(resumo.expira_em)}. Peça ao assistente para preparar de novo.
            </p>
          )}
          {resumo.estado === "pendente" && (
            <p className="flex items-center gap-2 text-sm text-[var(--p-text-muted)]">
              <Clock className="h-4 w-4" />
              Válido até {fmtHora(resumo.expira_em)}.
            </p>
          )}

          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="text-left text-[var(--p-text-muted)]">
                <tr>
                  <th className="py-2 pr-3 font-medium">Aluno</th>
                  <th className="py-2 pr-3 font-medium">Competência</th>
                  <th className="py-2 pr-3 font-medium">Vencimento</th>
                  <th className="py-2 pr-3 text-right font-medium">Valor</th>
                  <th className="py-2 font-medium">Situação</th>
                </tr>
              </thead>
              <tbody>
                {resumo.mensalidades.map((m) => (
                  <tr key={m.id} className="border-t border-[var(--p-border)]">
                    <td className="py-2 pr-3">
                      <div className="font-medium">{m.aluno || "(sem nome)"}</div>
                      {m.pagador && <div className="text-xs text-[var(--p-text-muted)]">{m.pagador}</div>}
                    </td>
                    <td className="py-2 pr-3">{m.competencia}</td>
                    <td className="py-2 pr-3">{fmtBRDate(m.vencimento)}</td>
                    <td className="py-2 pr-3 text-right">{money(m.valor)}</td>
                    <td className="py-2">{STATUS_PT[m.status] || m.status}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--p-border)] pt-4">
            <div className="text-sm">
              <div>
                Data do pagamento: <strong>{fmtBRDate(resumo.pago_em)}</strong>
              </div>
              <div>
                Total a dar baixa: <strong>{money(resumo.total_pendente)}</strong> ({pendentes.length}{" "}
                {pendentes.length === 1 ? "mensalidade pendente" : "mensalidades pendentes"})
              </div>
            </div>
            <div className="flex gap-2">
              <Link href="/financeiro/mensalidades" className="p-btn p-btn-ghost">
                Não confirmar
              </Link>
              <button className="p-btn p-btn-primary" onClick={confirmar} disabled={!podeConfirmar || enviando}>
                {enviando ? <Loader2 className="h-4 w-4 animate-spin" /> : <CheckCircle2 className="h-4 w-4" />}
                <span>Confirmar baixa</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
