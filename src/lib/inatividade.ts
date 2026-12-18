// Encerramento de sessão por inatividade (lado do navegador).
//
// A sessão do Supabase se renova sozinha indefinidamente; sem isto, quem
// pegasse o aparelho entraria direto. Guardamos no localStorage o horário do
// último uso (relógio do PRÓPRIO aparelho — nunca comparamos com hora do
// servidor, para não entrar em loop se o relógio do celular estiver errado).

export const LIMITE_INATIVIDADE_MS = 4 * 60 * 60 * 1000; // 4 horas
export const CHAVE_ULTIMO_USO = "fx.ultimoUso";
// last_sign_in_at do último login visto neste aparelho: muda a cada login
// novo, e aí o contador recomeça (evita expulsar logo após entrar).
export const CHAVE_ULTIMO_LOGIN = "fx.ultimoLogin";
// Só regrava o último uso se passou pelo menos isto (evita escrever a cada clique).
export const INTERVALO_GRAVACAO_MS = 30 * 1000;

/** true se o último uso registrado é mais antigo que o limite. */
export function expirou(
  ultimoUso: number | null | undefined,
  agora: number,
  limite: number = LIMITE_INATIVIDADE_MS
): boolean {
  if (!ultimoUso || !Number.isFinite(ultimoUso) || ultimoUso <= 0) return false;
  // Relógio voltou para trás (ultimoUso no "futuro"): não expulsa.
  if (ultimoUso > agora) return false;
  return agora - ultimoUso > limite;
}

/** Lê um número do localStorage (null se ausente/ inválido). */
export function lerNumero(valor: string | null): number | null {
  if (valor == null || valor === "") return null;
  const n = Number(valor);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/**
 * Decide o que fazer ao abrir o app com sessão ativa.
 * - login novo (last_sign_in_at diferente do visto) → "recomecar"
 * - último uso mais antigo que o limite → "sair"
 * - senão → "ok"
 */
export function decidirAoAbrir(params: {
  ultimoLoginVisto: string | null;
  ultimoLoginSessao: string | null | undefined;
  ultimoUso: number | null;
  agora: number;
  limite?: number;
}): "recomecar" | "sair" | "ok" {
  const { ultimoLoginVisto, ultimoLoginSessao, ultimoUso, agora, limite } = params;
  if (ultimoLoginSessao && ultimoLoginSessao !== ultimoLoginVisto) return "recomecar";
  if (expirou(ultimoUso, agora, limite)) return "sair";
  return "ok";
}
