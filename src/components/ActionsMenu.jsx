"use client";
// Menu de ações "⋯" de uma linha de tabela.
//
// O menu é renderizado em portal (document.body) com posição fixa, para não ser
// cortado por contêineres com overflow-hidden/overflow-x-auto (ex.: p-card com
// poucas linhas). Abre abaixo do botão; sem espaço, abre acima. Fecha ao clicar
// fora, rolar, redimensionar ou com Esc.
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Loader2, MoreHorizontal } from "lucide-react";

const LARGURA = 176; // w-44
const MARGEM = 8;
const ESPACO = 4;

export default function ActionsMenu({ busy = false, ariaLabel = "Ações", children }) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState(null);
  const btnRef = useRef(null);
  const menuRef = useRef(null);

  const close = () => {
    setOpen(false);
    setPos(null);
  };

  // Mede o menu já montado (invisível) e posiciona junto ao botão.
  useLayoutEffect(() => {
    if (!open) return;
    const b = btnRef.current?.getBoundingClientRect();
    const h = menuRef.current?.offsetHeight ?? 0;
    if (!b) return;
    const abaixo = b.bottom + ESPACO;
    const acima = b.top - ESPACO - h;
    const cabeAbaixo = abaixo + h <= window.innerHeight - MARGEM;
    const top = cabeAbaixo || acima < MARGEM ? abaixo : acima;
    const left = Math.min(
      Math.max(MARGEM, b.right - LARGURA),
      window.innerWidth - LARGURA - MARGEM
    );
    setPos({ top, left });
  }, [open]);

  useEffect(() => {
    if (!open) return;
    function onDown(e) {
      if (btnRef.current?.contains(e.target) || menuRef.current?.contains(e.target)) return;
      close();
    }
    function onKey(e) {
      if (e.key === "Escape") close();
    }
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    window.addEventListener("scroll", close, true);
    window.addEventListener("resize", close);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("resize", close);
    };
  }, [open]);

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        disabled={busy}
        onClick={() => (open ? close() : setOpen(true))}
        className="rounded p-1.5 text-[var(--p-text-muted)] hover:bg-[var(--p-surface-2)] disabled:opacity-50"
        aria-label={ariaLabel}
        aria-haspopup="menu"
        aria-expanded={open}
      >
        {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <MoreHorizontal className="h-4 w-4" />}
      </button>
      {open &&
        createPortal(
          <div
            ref={menuRef}
            role="menu"
            style={{
              position: "fixed",
              top: pos?.top ?? 0,
              left: pos?.left ?? 0,
              width: LARGURA,
              visibility: pos ? "visible" : "hidden",
            }}
            className="z-50 overflow-hidden rounded-lg border border-[var(--p-border)] bg-[var(--p-surface)] text-left shadow-lg"
          >
            {children(close)}
          </div>,
          document.body
        )}
    </>
  );
}
