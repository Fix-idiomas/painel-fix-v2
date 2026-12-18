"use client";

// Encerra a sessão após LIMITE_INATIVIDADE_MS sem uso neste aparelho e manda
// para o login. Enquanto checa, não renderiza o app (nada de dados na tela
// antes de saber se a sessão ainda vale).
//
// ⚠️ Regra do cadeado de auth: este componente NÃO assina onAuthStateChange;
// só chama auth.getSession()/signOut() fora de callbacks de auth.

import { useEffect, useRef, useState } from "react";
import { createClientComponentClient } from "@supabase/auth-helpers-nextjs";
import {
  CHAVE_ULTIMO_LOGIN,
  CHAVE_ULTIMO_USO,
  INTERVALO_GRAVACAO_MS,
  decidirAoAbrir,
  expirou,
  lerNumero,
} from "@/lib/inatividade";

function ler(chave) {
  try {
    return localStorage.getItem(chave);
  } catch {
    return null;
  }
}
function gravar(chave, valor) {
  try {
    localStorage.setItem(chave, String(valor));
  } catch {}
}

export default function InatividadeGuard({ children }) {
  const [liberado, setLiberado] = useState(false);
  const saindo = useRef(false);
  const ultimaGravacao = useRef(0);

  useEffect(() => {
    const supabase = createClientComponentClient();
    let vivo = true;

    async function sair() {
      if (saindo.current) return;
      saindo.current = true;
      setLiberado(false);
      try {
        await supabase.auth.signOut({ scope: "local" });
      } catch (e) {
        console.warn("Falha ao encerrar sessão por inatividade:", e?.message || e);
      }
      try {
        localStorage.removeItem(CHAVE_ULTIMO_USO);
        localStorage.removeItem("pf.session.ui");
      } catch {}
      const destino = window.location.pathname + window.location.search;
      window.location.replace(
        `/login?expirou=1&next=${encodeURIComponent(destino)}`
      );
    }

    function marcarUso(forcar = false) {
      const agora = Date.now();
      if (!forcar && agora - ultimaGravacao.current < INTERVALO_GRAVACAO_MS) return;
      ultimaGravacao.current = agora;
      gravar(CHAVE_ULTIMO_USO, agora);
    }

    // Checa ANTES de registrar o uso: ao voltar para uma aba esquecida, o
    // primeiro clique/tecla não pode "renovar" uma sessão já vencida.
    function checarOuMarcar() {
      if (saindo.current) return;
      if (expirou(lerNumero(ler(CHAVE_ULTIMO_USO)), Date.now())) {
        sair();
        return;
      }
      marcarUso();
    }

    function aoMudarVisibilidade() {
      if (document.visibilityState === "visible") checarOuMarcar();
    }

    (async () => {
      let ultimoLoginSessao = null;
      let temSessao = false;
      try {
        const { data } = await supabase.auth.getSession();
        temSessao = !!data?.session;
        ultimoLoginSessao = data?.session?.user?.last_sign_in_at ?? null;
      } catch {}
      if (!vivo) return;

      // Sem sessão: o middleware/SessionContext cuidam do redirecionamento.
      if (!temSessao) {
        setLiberado(true);
        return;
      }

      const decisao = decidirAoAbrir({
        ultimoLoginVisto: ler(CHAVE_ULTIMO_LOGIN),
        ultimoLoginSessao,
        ultimoUso: lerNumero(ler(CHAVE_ULTIMO_USO)),
        agora: Date.now(),
      });

      if (decisao === "sair") {
        sair();
        return;
      }
      if (decisao === "recomecar" && ultimoLoginSessao) {
        gravar(CHAVE_ULTIMO_LOGIN, ultimoLoginSessao);
      }
      marcarUso(true);
      setLiberado(true);
    })();

    const eventos = ["pointerdown", "keydown", "wheel", "touchstart"];
    eventos.forEach((ev) =>
      window.addEventListener(ev, checarOuMarcar, { passive: true })
    );
    document.addEventListener("visibilitychange", aoMudarVisibilidade);
    window.addEventListener("focus", checarOuMarcar);
    // Aba aberta e parada: some da tela quando vencer, mesmo sem interação.
    const timer = setInterval(() => {
      if (saindo.current) return;
      if (expirou(lerNumero(ler(CHAVE_ULTIMO_USO)), Date.now())) sair();
    }, 60 * 1000);

    return () => {
      vivo = false;
      eventos.forEach((ev) => window.removeEventListener(ev, checarOuMarcar));
      document.removeEventListener("visibilitychange", aoMudarVisibilidade);
      window.removeEventListener("focus", checarOuMarcar);
      clearInterval(timer);
    };
  }, []);

  if (!liberado) {
    return (
      <div className="grid min-h-screen place-items-center text-sm text-[var(--p-text-muted,#64748b)]">
        Verificando sessão…
      </div>
    );
  }
  return children;
}
