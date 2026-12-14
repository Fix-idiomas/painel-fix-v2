# Servidor MCP do Painel Fix

O app expõe um servidor **MCP (Model Context Protocol)** para que assistentes de IA
(Claude, ChatGPT, Cursor, Gemini CLI e outros compatíveis) consultem as finanças da
escola. É um padrão aberto: nada aqui é exclusivo de uma plataforma.

- **URL:** `https://fixdash.com.br/api/mcp`
- **Transporte:** Streamable HTTP (sem estado)
- **Fase atual:** 1 — **somente leitura**
- **Login:** OAuth 2.1 com PKCE, usando o servidor OAuth do Supabase Auth do projeto

## Ferramentas (fase 1)

| Ferramenta | Parâmetros | O que devolve | Critério |
|---|---|---|---|
| `contas_do_dia` | `data` (AAAA-MM-DD, opcional; padrão hoje em SP) | contas a pagar (gastos) e a receber (mensalidades e outras receitas) que vencem na data, com status, valor e data do pagamento | vencimento = data; canceladas fora |
| `resumo_do_mes` | `mes` (1–12), `ano` (opcionais; padrão mês atual) | entradas, saídas, saldo realizado e previsto, contas pendentes | vencimento no mês (igual ao Dashboard financeiro) |
| `mensalidades_do_mes` | `mes`, `ano` | mensalidades por aluno: pagador, valor, vencimento, status, data do pagamento, totais | mês de competência (igual à tela Mensalidades) |
| `alunos_ativos` | — | nome, mensalidade, dia de vencimento, pagador | status `ativo` |

Todas são marcadas `readOnlyHint: true`. Nenhuma devolve CPF, e-mail, endereço, data de
nascimento ou foto. Gastos não têm "favorecido" cadastrado: descrição + categoria
identificam a conta. Quando os gastos recorrentes do mês ainda não foram gerados
(Financeiro → Gastos → Gerar), as ferramentas avisam no campo `avisos`.

## Arquitetura

```
cliente MCP ──► /api/mcp
                 1. limite por IP (em memória, por instância)            ipRateLimit.ts
                 2. OAuth obrigatório (withMcpAuth + verifyToken)         auth.ts
                    - token com client_id (veio do fluxo OAuth)
                    - confirmado pelo Supabase (auth.getUser)
                    - usuário em MCP_ALLOWED_USER_IDS
                 3. limite por usuário (30/min, 500/24h)                 callLog.ts
                 4. ferramenta, com o TOKEN DO USUÁRIO + anon key → RLS   tools/*.ts
                 5. registro em mcp_call_log (falhou → nada é devolvido)  callLog.ts
```

- `src/app/api/mcp/route.ts` — rota MCP.
- `src/app/.well-known/oauth-protected-resource/[[...rest]]/route.ts` — Protected Resource
  Metadata (RFC 9728): diz ao cliente que o login é no Supabase Auth do projeto.
- `src/lib/mcp/registry.ts` — catálogo; fase 2 só declarada (ver abaixo).
- `db/migrations/20261211_mcp_call_log.sql` — tabela de registro (RLS: cada usuário só
  grava/lê as próprias linhas; só tokens OAuth gravam).

**Sem service role:** o MCP nunca usa a chave de serviço. As consultas rodam com o token
do próprio usuário, então valem as mesmas regras de acesso (RLS) do app.

### Token do MCP é somente leitura no banco

`db/migrations/20261214_mcp_token_somente_leitura.sql` garante o "só leitura" na
**credencial**, não só no código do MCP. Tokens OAuth (têm a claim `client_id`; a sessão
do app não tem):

- **API de dados:** a função `public.mcp_somente_leitura()` roda antes de toda requisição
  REST (`pgrst.db_pre_request`). Para tokens OAuth só passam `GET`/`HEAD` (RPC via GET roda
  em transação READ ONLY) e o `POST /mcp_call_log`. O resto (inclusive `POST /rpc/...`)
  recebe **403** "Clientes OAuth (MCP) têm acesso somente leitura."
- **Storage:** policies RESTRICTIVE em `storage.objects` bloqueiam upload/alteração/remoção.
- **Auth API** (`PUT /auth/v1/user` etc.): o próprio Supabase já recusa tokens OAuth.

Validado em produção em 2026-12-14 com um token OAuth real (escritas → 403, leituras → 200)
e com baixa/reabertura de mensalidade no app (sessão normal não é afetada).

**Desfazer em emergência:**
`alter role authenticator reset pgrst.db_pre_request; notify pgrst, 'reload config';`

### Variáveis de ambiente (Vercel, só servidor)

| Variável | Valor |
|---|---|
| `MCP_ALLOWED_USER_IDS` | UUIDs (separados por vírgula) das contas que podem usar o MCP. Vazia = ninguém entra. |

Usa também `NEXT_PUBLIC_SUPABASE_URL` e `NEXT_PUBLIC_SUPABASE_ANON_KEY`, que já existem.

## Como conectar

> Pré-requisito (entrega 3): servidor OAuth 2.1 ligado no Supabase (Authentication →
> OAuth Server), tela de consentimento `/oauth/consent` publicada e os clientes
> cadastrados (Authentication → OAuth Apps). Sem isso a URL responde 401 para todos.

### Claude (claude.ai, app desktop e celular)

1. Em **Configurações → Conectores**, clique em **Adicionar conector personalizado**.
2. Nome: `Painel Fix`. URL: `https://fixdash.com.br/api/mcp`.
3. Em **Configurações avançadas**, escolha **Seu próprio cliente OAuth** e informe o
   *client ID* (e o *secret*, se houver) cadastrado no Supabase para o Claude, com o
   redirecionamento `https://claude.ai/api/mcp/auth_callback`.
4. Clique em **Conectar**: abre o login do Painel Fix → entre com a sua conta → autorize
   na tela de consentimento.
5. Numa conversa, ative o conector e pergunte, por exemplo: "as contas de hoje foram pagas?".

### ChatGPT

1. Ative o **modo desenvolvedor** (Configurações → Apps e conectores → Avançado).
2. **Criar** conector: nome `Painel Fix`, URL `https://fixdash.com.br/api/mcp`,
   autenticação **OAuth**.
3. Informe o *client ID* cadastrado para o ChatGPT. O endereço de retorno que o ChatGPT
   mostra na tela de configuração deve estar cadastrado no cliente do Supabase.
4. Conecte, faça login no Painel Fix e autorize.

### Outros clientes (Cursor, Gemini CLI, MCP Inspector…)

Use a mesma URL com OAuth. Cada cliente precisa de um *client ID* próprio cadastrado
no Supabase com o endereço de retorno dele.

## Fase 2 (não liberada)

Ferramentas de escrita (`marcar_como_pago`, `lancar_mensalidade`) estão só declaradas
em `WRITE_TOOLS_PLANEJADAS` (registry.ts) e o servidor **recusa subir** se alguma for
habilitada. Antes de liberar: nova revisão de segurança, confirmação explícita do dono
antes de gravar (resumo + código de confirmação de uso único) e registro do id alterado
no `mcp_call_log`.

Objetivo de longo prazo: o MCP poder gravar, alterar, apagar e chamar funções de escrita
em todo o app **conforme as permissões do usuário**. Caminho: as regras de negócio viram
funções SQL (RPC) usadas pelo app e pelo MCP, e o `mcp_somente_leitura()` passa a liberar
apenas uma **lista de RPCs de escrita aprovadas** — cada uma checando permissões no banco
(RLS + `is_admin_or_*`). Nunca um desbloqueio geral.

## Pendências de segurança (próximas fases)

1. **Chaves de assinatura assimétricas no Supabase** (hoje HS256; o JWKS público está
   vazio). Permite validar o token localmente e checar `aud`/`iss` sem ida ao Supabase.
2. **Verificação em duas etapas (MFA)** na conta do dono e exigir `aal2` no token.
3. **Rate limit na borda** (Firewall da Vercel) para `/api/mcp` — o limite por IP atual é
   só por instância.
4. **Escopo/audiência do token:** o Supabase ainda não restringe o token ao recurso
   `/api/mcp` (RFC 8707). Avaliar hook de access token com `aud` próprio para o MCP.
5. **Alertas:** avisar por e-mail em chamadas negadas repetidas ou em `rate_limited`.
6. **Retenção do `mcp_call_log`** (ex.: apagar após 180 dias) e painel para consultá-lo.
7. **Servidor OAuth do Supabase está em beta** — acompanhar mudanças.
8. **Dados enviados a terceiros:** nomes e valores vão para o provedor da IA a cada
   consulta. Manter o mínimo e desligar o uso de conversas para treino nas plataformas.
9. **Regras de cálculo duplicadas** entre o MCP (`format.ts`, `tools/*`) e o app
   (`financeKpisGateway`, `paymentGateway`, páginas). Divergências conhecidas: o card
   "Resumo do mês" conta recebido por `paid_at`, ignora outras receitas e soma repasse a
   professores; `mensalidades_do_mes` filtra por `competence_month` e a tela por `due_date`
   (hoje sem diferença nos dados). Unificar em RPCs depois de definir o critério oficial.
