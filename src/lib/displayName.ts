// Nome para exibir (saudação da Recepção, menu do usuário).
//
// O cadastro guarda o nome em user_metadata.full_name (é o que "Minha conta"
// edita). A sessão lia `user_metadata.name`, que nenhum usuário tem, e por isso
// todos viam o e-mail na saudação. Ordem: full_name → name → display_name →
// nome salvo no vínculo com a escola (user_claims.user_name_snapshot) → e-mail.

type UserLike = { email?: string | null; user_metadata?: Record<string, unknown> | null } | null | undefined;
type ClaimLike = { user_name_snapshot?: string | null } | null | undefined;

export function displayNameOf(user: UserLike, claim?: ClaimLike): string {
  const meta = user?.user_metadata ?? {};
  const candidates = [meta.full_name, meta.name, meta.display_name, claim?.user_name_snapshot, user?.email];
  for (const c of candidates) {
    const s = String(c ?? "").trim();
    if (s) return s;
  }
  return "Usuário";
}
