// Escopos OAuth que o servidor MCP anuncia aos clientes (RFC 9728, scopes_supported).
//
// Sem esta lista, o claude.ai pediu TODOS os escopos do Supabase Auth, inclusive
// `openid`. Com `openid` o Supabase emite um ID token assinado com a chave HS256
// legada do projeto (JWKS público vazio), que um cliente público não consegue
// validar — e o claude.ai abortou a conexão (2026-12-11). O MCP não precisa de
// OIDC: basta `email` (identificação mínima) e `offline_access` (refresh token,
// para não exigir login a cada hora).
// Quando o projeto migrar para chaves assimétricas (pendência de segurança nº 1),
// `openid` volta a ser possível — mas continua desnecessário.
export const MCP_SCOPES_SUPPORTED = ["email", "offline_access"] as const;
