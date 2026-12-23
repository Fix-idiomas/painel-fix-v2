"use client";

// Confirmação, no site, de um pedido PREPARADO pelo MCP (assistente de IA):
// baixa de mensalidades, registro de aula, baixa de gastos/outras receitas,
// novo gasto/outra receita, mudança de grade da turma ou troca de turma do
// aluno. A IA não consegue confirmar: o
// banco só aceita a confirmação vinda da sessão do site. Link: /mcp/confirmar/<código>.
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { AlertCircle, AlertTriangle, CheckCircle2, Clock, Loader2, ShieldCheck } from "lucide-react";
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
function fmtHoras(h) {
  const n = Number(h) || 0;
  return `${String(n).replace(".", ",")} h`;
}
const STATUS_PT = { pending: "pendente", paid: "paga", canceled: "cancelada" };

const TIPO_PT = { gasto: "gasto", outra_receita: "outra receita" };
const TIPO_PLURAL = { gasto: "gastos", outra_receita: "outras receitas" };

function titulo(resumo) {
  switch (resumo?.acao) {
    case "baixa_mensalidades":
      return "Confirmar baixa de mensalidades";
    case "registro_aula":
      return "Confirmar registro de aula";
    case "baixa_lancamentos":
      return `Confirmar baixa de ${TIPO_PLURAL[resumo.tipo] || "lançamentos"}`;
    case "novo_lancamento":
      return `Confirmar novo ${resumo.tipo === "gasto" ? "gasto" : "lançamento de outra receita"}`;
    case "grade_turma":
      return "Confirmar mudança de horário da turma";
    case "troca_turma":
      return "Confirmar troca de turma";
    default:
      return "Confirmar pedido do assistente";
  }
}

const VOLTAR = {
  baixa_mensalidades: "/financeiro/mensalidades",
  registro_aula: "/turmas",
  grade_turma: "/turmas",
  troca_turma: "/turmas",
};
function voltarPara(resumo) {
  if (VOLTAR[resumo?.acao]) return VOLTAR[resumo.acao];
  return resumo?.tipo === "outra_receita" ? "/financeiro/outras-receitas" : "/financeiro/gastos";
}

// ─── Baixa de mensalidades ───────────────────────────────────────
function ResumoBaixa({ resumo }) {
  const pendentes = (resumo.mensalidades || []).filter((m) => m.status === "pending");
  return (
    <>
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
            {(resumo.mensalidades || []).map((m) => (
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
      <div className="text-sm">
        <div>
          Data do pagamento: <strong>{fmtBRDate(resumo.pago_em)}</strong>
        </div>
        <div>
          Total a dar baixa: <strong>{money(resumo.total_pendente)}</strong> ({pendentes.length}{" "}
          {pendentes.length === 1 ? "mensalidade pendente" : "mensalidades pendentes"})
        </div>
      </div>
    </>
  );
}

function podeConfirmarBaixa(resumo) {
  return (resumo.mensalidades || []).some((m) => m.status === "pending");
}

function ResultadoBaixa({ r }) {
  return (
    <>
      <p className="flex items-center gap-2 font-semibold text-[var(--p-success)]">
        <CheckCircle2 className="h-5 w-5" />
        Baixa feita em {r.baixadas} {r.baixadas === 1 ? "mensalidade" : "mensalidades"} · {money(r.total)} · pago em{" "}
        {fmtBRDate(r.pago_em)}
      </p>
      {r.ignoradas?.length > 0 && (
        <p className="text-sm text-[var(--p-text-muted)]">
          Ignoradas (deixaram de estar pendentes): {r.ignoradas.map((i) => i.aluno || i.id).join(", ")}
        </p>
      )}
      <Link href="/financeiro/mensalidades" className="p-btn p-btn-ghost inline-flex">
        Ver mensalidades
      </Link>
    </>
  );
}

// ─── Registro de aula ────────────────────────────────────────────
function ResumoAula({ resumo }) {
  const presencas = resumo.presencas || [];
  const ausentes = presencas.filter((p) => !p.presente).length;
  return (
    <>
      <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm sm:grid-cols-4">
        <div className="col-span-2">
          <dt className="text-[var(--p-text-muted)]">Turma</dt>
          <dd className="font-medium">{resumo.turma || "—"}</dd>
          {resumo.professor && <dd className="text-xs text-[var(--p-text-muted)]">Prof. {resumo.professor}</dd>}
        </div>
        <div>
          <dt className="text-[var(--p-text-muted)]">Data e horário</dt>
          <dd className="font-medium">
            {fmtBRDate(resumo.data)} · {resumo.hora}
          </dd>
        </div>
        <div>
          <dt className="text-[var(--p-text-muted)]">Duração</dt>
          <dd className="font-medium">{fmtHoras(resumo.duracao_horas)}</dd>
        </div>
      </dl>

      <div className="text-sm">
        <div className="text-[var(--p-text-muted)]">Conteúdo ministrado</div>
        <p className="mt-1 whitespace-pre-wrap rounded-md border border-[var(--p-border)] p-3">
          {resumo.conteudo || <span className="text-[var(--p-text-muted)]">(sem conteúdo)</span>}
        </p>
      </div>

      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="text-left text-[var(--p-text-muted)]">
            <tr>
              <th className="py-2 pr-3 font-medium">Aluno</th>
              <th className="py-2 pr-3 font-medium">Presença</th>
              <th className="py-2 font-medium">Observação</th>
            </tr>
          </thead>
          <tbody>
            {presencas.map((p) => (
              <tr key={p.aluno_id} className="border-t border-[var(--p-border)]">
                <td className="py-2 pr-3 font-medium">{p.aluno}</td>
                <td className={`py-2 pr-3 ${p.presente ? "" : "font-medium text-[var(--p-danger)]"}`}>
                  {p.presente ? "presente" : "ausente"}
                  {!p.informado && <span className="text-xs text-[var(--p-text-muted)]"> (padrão)</span>}
                </td>
                <td className="py-2">{p.observacao || ""}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="mt-2 text-xs text-[var(--p-text-muted)]">
          {presencas.length} {presencas.length === 1 ? "aluno ativo" : "alunos ativos"} · {ausentes}{" "}
          {ausentes === 1 ? "ausente" : "ausentes"}. A aula entra no repasse do professor.
        </p>
      </div>
    </>
  );
}

function ResultadoAula({ r }) {
  return (
    <>
      <p className="flex items-center gap-2 font-semibold text-[var(--p-success)]">
        <CheckCircle2 className="h-5 w-5" />
        Aula registrada · {r.turma} · {fmtBRDate(r.data)} {r.hora} · {fmtHoras(r.duracao_horas)} · {r.presentes} de{" "}
        {r.presencas} presentes
      </p>
      <Link href="/turmas" className="p-btn p-btn-ghost inline-flex">
        Ver turmas
      </Link>
    </>
  );
}

// ─── Baixa de gastos / outras receitas ───────────────────────────
function ResumoBaixaLancamentos({ resumo }) {
  const itens = resumo.lancamentos || [];
  const pendentes = itens.filter((m) => m.status === "pending");
  return (
    <>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="text-left text-[var(--p-text-muted)]">
            <tr>
              <th className="py-2 pr-3 font-medium">Descrição</th>
              <th className="py-2 pr-3 font-medium">Vencimento</th>
              <th className="py-2 pr-3 text-right font-medium">Valor</th>
              <th className="py-2 font-medium">Situação</th>
            </tr>
          </thead>
          <tbody>
            {itens.map((m) => (
              <tr key={m.id} className="border-t border-[var(--p-border)]">
                <td className="py-2 pr-3">
                  <div className="font-medium">{m.descricao || "(sem título)"}</div>
                  <div className="text-xs text-[var(--p-text-muted)]">
                    {[m.categoria, m.centro_custo].filter(Boolean).join(" · ")}
                  </div>
                </td>
                <td className="py-2 pr-3">{fmtBRDate(m.vencimento)}</td>
                <td className="py-2 pr-3 text-right">{money(m.valor)}</td>
                <td className="py-2">{STATUS_PT[m.status] || m.status}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="text-sm">
        <div>
          Data do pagamento: <strong>{fmtBRDate(resumo.pago_em)}</strong>
        </div>
        <div>
          Total a dar baixa: <strong>{money(resumo.total_pendente)}</strong> ({pendentes.length}{" "}
          {pendentes.length === 1 ? "pendente" : "pendentes"})
        </div>
      </div>
    </>
  );
}

function ResultadoBaixaLancamentos({ r }) {
  return (
    <>
      <p className="flex items-center gap-2 font-semibold text-[var(--p-success)]">
        <CheckCircle2 className="h-5 w-5" />
        Baixa feita em {r.baixados} {r.baixados === 1 ? TIPO_PT[r.tipo] : TIPO_PLURAL[r.tipo]} · {money(r.total)} ·
        pago em {fmtBRDate(r.pago_em)}
      </p>
      {r.ignorados?.length > 0 && (
        <p className="text-sm text-[var(--p-text-muted)]">
          Ignorados (deixaram de estar pendentes): {r.ignorados.map((i) => i.descricao || i.id).join(", ")}
        </p>
      )}
    </>
  );
}

// ─── Novo gasto / outra receita ──────────────────────────────────
function ResumoNovoLancamento({ resumo }) {
  const n = Number(resumo.parcelas) || 1;
  const lista = resumo.lista_parcelas || [];
  return (
    <>
    <dl className="grid grid-cols-2 gap-x-4 gap-y-3 text-sm">
      <div className="col-span-2">
        <dt className="text-[var(--p-text-muted)]">Descrição</dt>
        <dd className="font-medium">{resumo.descricao}</dd>
      </div>
      <div>
        <dt className="text-[var(--p-text-muted)]">{n > 1 ? "Valor de cada parcela" : "Valor"}</dt>
        <dd className="text-lg font-semibold">{money(resumo.valor)}</dd>
        {n > 1 && (
          <dd className="text-xs text-[var(--p-text-muted)]">
            {n} parcelas · total {money(resumo.total)}
          </dd>
        )}
      </div>
      <div>
        <dt className="text-[var(--p-text-muted)]">{n > 1 ? "1º vencimento" : "Vencimento"}</dt>
        <dd className="font-medium">
          {fmtBRDate(resumo.vencimento)} <span className="text-xs text-[var(--p-text-muted)]">(competência {resumo.competencia})</span>
        </dd>
      </div>
      <div>
        <dt className="text-[var(--p-text-muted)]">Categoria</dt>
        <dd className="font-medium">{resumo.categoria || "—"}</dd>
      </div>
      <div>
        <dt className="text-[var(--p-text-muted)]">Centro de custo</dt>
        <dd className="font-medium">{resumo.centro_custo}</dd>
      </div>
      <div className="col-span-2">
        <dt className="text-[var(--p-text-muted)]">Situação ao lançar</dt>
        <dd className="font-medium">
          {resumo.pago_em
            ? n > 1
              ? `1ª parcela já paga em ${fmtBRDate(resumo.pago_em)}; as demais pendentes`
              : `já pago em ${fmtBRDate(resumo.pago_em)}`
            : "pendente"}
        </dd>
      </div>
    </dl>
    {lista.length > 0 && (
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="text-left text-[var(--p-text-muted)]">
            <tr>
              <th className="py-2 pr-3 font-medium">Parcela</th>
              <th className="py-2 pr-3 font-medium">Vencimento</th>
              <th className="py-2 pr-3 text-right font-medium">Valor</th>
              <th className="py-2 font-medium">Situação</th>
            </tr>
          </thead>
          <tbody>
            {lista.map((p) => (
              <tr key={p.parcela} className="border-t border-[var(--p-border)]">
                <td className="py-2 pr-3 tabular-nums">{p.parcela}</td>
                <td className="py-2 pr-3">{fmtBRDate(p.vencimento)}</td>
                <td className="py-2 pr-3 text-right">{money(p.valor)}</td>
                <td className="py-2">{p.pago_em ? `paga em ${fmtBRDate(p.pago_em)}` : "pendente"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    )}
    </>
  );
}

function ResultadoNovoLancamento({ r }) {
  return (
    <p className="flex items-center gap-2 font-semibold text-[var(--p-success)]">
      <CheckCircle2 className="h-5 w-5" />
      {Number(r.parcelas) > 1 ? (
        <>
          {r.tipo === "gasto" ? "Gasto lançado" : "Outra receita lançada"} em {r.parcelas} parcelas · {r.descricao} ·{" "}
          {money(r.valor)} cada (total {money(r.total)}) · de {fmtBRDate(r.vencimento)} a {fmtBRDate(r.ultimo_vencimento)}
        </>
      ) : (
        <>
          {r.tipo === "gasto" ? "Gasto lançado" : "Outra receita lançada"} · {r.descricao} · {money(r.valor)} · venc.{" "}
          {fmtBRDate(r.vencimento)}
        </>
      )}
      {r.pago_em ? ` · ${Number(r.parcelas) > 1 ? "1ª paga" : "pago"} em ${fmtBRDate(r.pago_em)}` : ""}
    </p>
  );
}

// ─── Grade da turma / troca de turma ─────────────────────────────
function Grade({ grade }) {
  if (!grade?.length) return <span className="text-[var(--p-text-muted)]">sem horário</span>;
  return (
    <ul className="space-y-0.5">
      {grade.map((g) => (
        <li key={`${g.dia_semana}-${g.hora}`}>
          {g.dia} · {g.hora} · {fmtHoras(g.duracao_horas)}
        </li>
      ))}
    </ul>
  );
}

function ResumoGradeTurma({ resumo }) {
  return (
    <>
      <div className="text-sm">
        <div className="font-medium">{resumo.turma}</div>
        {resumo.professor && <div className="text-xs text-[var(--p-text-muted)]">Prof. {resumo.professor}</div>}
        {resumo.alunos?.length > 0 && (
          <div className="text-xs text-[var(--p-text-muted)]">Alunos: {resumo.alunos.join(", ")}</div>
        )}
      </div>
      <div className="grid grid-cols-1 gap-3 text-sm sm:grid-cols-2">
        <div className="rounded-md border border-[var(--p-border)] p-3">
          <div className="mb-1 text-[var(--p-text-muted)]">Horário atual</div>
          <Grade grade={resumo.grade_antes} />
        </div>
        <div className="rounded-md border border-[var(--p-primary)] p-3">
          <div className="mb-1 text-[var(--p-text-muted)]">Novo horário</div>
          <div className="font-medium">
            <Grade grade={resumo.grade_depois} />
          </div>
        </div>
      </div>
      <p className="text-xs text-[var(--p-text-muted)]">Aulas já registradas não mudam. A agenda passa a usar o novo horário.</p>
    </>
  );
}

function ResultadoGradeTurma({ r }) {
  return (
    <>
      <p className="flex items-center gap-2 font-semibold text-[var(--p-success)]">
        <CheckCircle2 className="h-5 w-5" />
        Horário da turma {r.turma} atualizado
      </p>
      <div className="text-sm">
        <Grade grade={r.grade} />
      </div>
      <Link href="/turmas" className="p-btn p-btn-ghost inline-flex">
        Ver turmas
      </Link>
    </>
  );
}

function CartaoTurma({ rotulo, t, destaque }) {
  return (
    <div className={`rounded-md border p-3 ${destaque ? "border-[var(--p-primary)]" : "border-[var(--p-border)]"}`}>
      <div className="mb-1 text-[var(--p-text-muted)]">{rotulo}</div>
      {t ? (
        <>
          <div className="font-medium">{t.turma}</div>
          {t.professor && <div className="text-xs text-[var(--p-text-muted)]">Prof. {t.professor}</div>}
          <div className="mt-1 text-xs">
            <Grade grade={t.grade} />
          </div>
        </>
      ) : (
        <div className="text-[var(--p-text-muted)]">não sai de nenhuma turma</div>
      )}
    </div>
  );
}

function ResumoTrocaTurma({ resumo }) {
  const entra = resumo.entra_em;
  return (
    <>
      <div className="text-sm">
        Aluno: <strong>{resumo.aluno}</strong>
      </div>
      <div className="grid grid-cols-1 gap-3 text-sm sm:grid-cols-2">
        <CartaoTurma rotulo="Sai de" t={resumo.sai_de} />
        <CartaoTurma rotulo="Entra em" t={entra} destaque />
      </div>
      <div className="text-sm">
        {entra?.capacidade != null && (
          <div className="text-xs text-[var(--p-text-muted)]">
            {entra.turma}: {entra.alunos_ativos} de {entra.capacidade} vagas ocupadas hoje.
          </div>
        )}
        <div className="mt-1">
          Turmas do aluno depois da troca: <strong>{(resumo.turmas_depois || []).join(", ") || "—"}</strong>
        </div>
      </div>
      <p className="text-xs text-[var(--p-text-muted)]">Presenças já registradas e mensalidades não mudam.</p>
    </>
  );
}

function ResultadoTrocaTurma({ r }) {
  return (
    <>
      <p className="flex items-center gap-2 font-semibold text-[var(--p-success)]">
        <CheckCircle2 className="h-5 w-5" />
        {r.aluno} {r.saiu_de ? `saiu de ${r.saiu_de} e ` : ""}entrou em {r.entrou_em}
      </p>
      <Link href="/turmas" className="p-btn p-btn-ghost inline-flex">
        Ver turmas
      </Link>
    </>
  );
}

function Resumo({ resumo }) {
  switch (resumo.acao) {
    case "registro_aula":
      return <ResumoAula resumo={resumo} />;
    case "baixa_lancamentos":
      return <ResumoBaixaLancamentos resumo={resumo} />;
    case "novo_lancamento":
      return <ResumoNovoLancamento resumo={resumo} />;
    case "grade_turma":
      return <ResumoGradeTurma resumo={resumo} />;
    case "troca_turma":
      return <ResumoTrocaTurma resumo={resumo} />;
    default:
      return <ResumoBaixa resumo={resumo} />;
  }
}

function Resultado({ r }) {
  switch (r.acao) {
    case "registro_aula":
      return <ResultadoAula r={r} />;
    case "baixa_lancamentos":
      return <ResultadoBaixaLancamentos r={r} />;
    case "novo_lancamento":
      return <ResultadoNovoLancamento r={r} />;
    case "grade_turma":
      return <ResultadoGradeTurma r={r} />;
    case "troca_turma":
      return <ResultadoTrocaTurma r={r} />;
    default:
      return <ResultadoBaixa r={r} />;
  }
}

function temO_QueConfirmar(resumo) {
  if (!resumo) return false;
  if (resumo.acao === "baixa_mensalidades") return podeConfirmarBaixa(resumo);
  if (resumo.acao === "baixa_lancamentos") return (resumo.lancamentos || []).some((m) => m.status === "pending");
  return true;
}

// ─── Página ──────────────────────────────────────────────────────
export default function ConfirmarPedidoMcpPage() {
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
      setResumo(await financeGateway.getMcpConfirmacao(String(codigo || "")));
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
      setResultado(await financeGateway.confirmMcpConfirmacao(String(codigo || "")));
    } catch (e) {
      setErro(e?.message || "Não foi possível confirmar.");
      carregar();
    } finally {
      setEnviando(false);
    }
  }

  const acao = resumo?.acao;
  const podeConfirmar = resumo?.estado === "pendente" && temO_QueConfirmar(resumo) && !resultado;
  const voltar = voltarPara(resumo);

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">{titulo(resumo)}</h1>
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
          <Resultado r={resultado} />
          {(resultado.acao === "baixa_lancamentos" || resultado.acao === "novo_lancamento") && (
            <Link href={voltar} className="p-btn p-btn-ghost inline-flex">
              {resultado.tipo === "outra_receita" ? "Ver outras receitas" : "Ver gastos"}
            </Link>
          )}
        </div>
      )}

      {resumo && !resultado && (
        <div className="p-card space-y-4 p-5">
          {resumo.estado === "usado" && (
            <p className="text-sm font-medium">Este pedido já foi confirmado às {fmtHora(resumo.usado_em)}. Nada a fazer.</p>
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

          {(resumo.avisos || []).map((a) => (
            <p
              key={a}
              className="flex items-start gap-2 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900"
            >
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              {a}
            </p>
          ))}

          <Resumo resumo={resumo} />

          <div className="flex flex-wrap justify-end gap-2 border-t border-[var(--p-border)] pt-4">
            <Link href={voltar} className="p-btn p-btn-ghost">
              Não confirmar
            </Link>
            <button className="p-btn p-btn-primary" onClick={confirmar} disabled={!podeConfirmar || enviando}>
              {enviando ? <Loader2 className="h-4 w-4 animate-spin" /> : <CheckCircle2 className="h-4 w-4" />}
              <span>{acao === "registro_aula"
                  ? "Confirmar registro"
                  : acao === "novo_lancamento"
                    ? "Confirmar lançamento"
                    : acao === "grade_turma" || acao === "troca_turma"
                      ? "Confirmar mudança"
                      : "Confirmar baixa"}</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
