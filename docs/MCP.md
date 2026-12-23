# Servidor MCP do Painel Fix

O app expõe um servidor **MCP (Model Context Protocol)** para que assistentes de IA
(Claude, ChatGPT, Cursor, Gemini CLI e outros compatíveis) consultem as finanças da
escola. É um padrão aberto: nada aqui é exclusivo de uma plataforma.

- **URL:** `https://fixdash.com.br/api/mcp`
- **Transporte:** Streamable HTTP (sem estado)
- **Fase atual:** leitura + primeira escrita (baixa de mensalidades: o MCP prepara, o usuário confirma no site)
- **Login:** OAuth 2.1 com PKCE, usando o servidor OAuth do Supabase Auth do projeto

## Ferramentas (fase 1)

| Ferramenta | Parâmetros | O que devolve | Critério |
|---|---|---|---|
| `contas_do_dia` | `data` (AAAA-MM-DD, opcional; padrão hoje em SP) | contas a pagar (gastos) e a receber (mensalidades e outras receitas) que vencem na data, com status, valor e data do pagamento | vencimento = data; canceladas fora |
| `resumo_do_mes` | `mes` (1–12), `ano` (opcionais; padrão mês atual) | entradas, saídas, saldo realizado e previsto, contas pendentes | vencimento no mês (igual ao Dashboard financeiro) |
| `mensalidades_do_mes` | `mes`, `ano` | mensalidades por aluno: pagador, valor, vencimento, status, data do pagamento, totais | mês de competência (igual à tela Mensalidades) |
| `alunos_ativos` | — | nome, mensalidade, dia de vencimento, pagador | status `ativo` |
| `turmas` | — | turmas com professor, grade, alunos ativos (id, nome) e última aula | RLS (dono vê todas; professor, as suas) |
| `aulas_da_turma` | `turma_id`, `limite` (1–50, padrão 10) | últimas aulas: data/hora, duração, conteúdo, presentes e ausentes | — |
| `lancamentos` | `tipo` (gasto \| outra_receita), `de`, `ate` (máx. 400 dias), `situacao` (todos, pendentes, atrasados, pagos) | gastos ou outras receitas com id, descrição, categoria, centro, valor, vencimento, situação, pago_em (até 300) | vencimento no período; cancelados fora |
| `categorias_gasto` | — | categorias de gasto ativas | — |
| `ficha_aluno` | `aluno` (nome, parte do nome ou id) | situação, mensalidade, pagador (só nome), turmas/professor, frequência 90 dias, mensalidades (12 meses para trás, 2 à frente) e total em aberto/atrasado. Vários com o nome → só `candidatos` (id, nome). **Sem** CPF, e-mail, endereço, nascimento, foto | RLS do usuário |
| `repasse_professores` | `mes`, `ano` | repasse **estimado** por professor (aulas, horas, valor), total, professores sem aulas, avisos | período de pagamento que termina no mês (`fin_periodo_professores`); exige leitura do financeiro |
| `pendencias_cadastro` | — | pendências por tipo (id e nome, até 50 por tipo): alunos ativos sem pagador/valor/dia/turma/mensalidade no mês/aula há 30 dias, inativos com mensalidade em aberto, pagadores sem e-mail, turmas sem professor ou alunos, professores sem valor-hora | só tipos com pendência |

### Escrita — o MCP prepara, o usuário confirma NO SITE

| Ferramenta | Parâmetros | O que faz |
|---|---|---|
| `preparar_baixa_mensalidades` | `ids` (1–50, de `mensalidades_do_mes`/`contas_do_dia`), `pago_em` (opcional; padrão hoje SP; não futura, até 1 ano atrás) | **não altera nada**: devolve resumo (aluno, valor, total, data) + `link_confirmacao` (`/mcp/confirmar/<código>`, uso único, 15 min, preso ao usuário). Só pendentes entram |

| `preparar_registro_aula` | `turma_id`, `data`, `hora`/`duracao_horas` (opcionais: vêm da grade), `conteudo` (até 2000), `presencas` [{`aluno_id`, `presente`, `observacao`}] (não informados = presentes) | **não registra nada**: resumo + `link_confirmacao`; avisa se a turma já tem aula no dia. Só dono ou professor da turma |
| `preparar_baixa_lancamentos` | `tipo`, `ids` (1–50), `pago_em` | baixa de gastos ou outras receitas; mesmas regras da baixa de mensalidades |
| `preparar_lancamento` | `tipo`, `descricao`, `valor` (>0, ≤ 1 milhão), `vencimento` (1 ano atrás a 2 à frente), `categoria` (gasto: da lista), `centro_custo` (gasto: PJ/PF), `pago_em` (opcional; parcelado: só a 1ª), `parcelas` (1–48, padrão 1) | novo gasto ou outra receita; competência = mês do vencimento; aviso de duplicidade. Parcelado: a série inteira num único link/transação, `valor` por parcela, título `(k/N)`; outra receita grava `installment_index`/`installments_total` (o "cancelar parcelas futuras" do site reconhece) |
| `preparar_grade_turma` | `turma_id`, `grade` (1–7 × `dia_semana` 0–6, `hora` HH:MM, `duracao_horas` ≤ 8) — grade COMPLETA nova | troca a grade (`turmas.meeting_rules`); avisos de conflito com outras turmas do professor/alunos; na confirmação, recusa se a grade mudou desde o preparo. Só dono/admin |
| `preparar_troca_turma` | `aluno_id`, `turma_destino_id`, `turma_origem_id` (opcional; sem ela só inclui) | sai da origem e entra no destino (`turma_members`); recusa aluno inativo, já no destino ou fora da origem; avisos de turma lotada, conflito de horário e turma que fica vazia. Só dono/admin |

A página `/mcp/confirmar/<código>` é única para todos os pedidos (funções genéricas
`mcp_confirmacao_ver`/`_confirmar`, que despacham pela ação). Aula registrada entra no repasse
ao professor — por isso também exige confirmação no site (`20261217_mcp_registro_aulas.sql`).
Gastos e outras receitas: `20261217_mcp_gastos_outras_receitas.sql`.

A baixa só acontece quando o usuário abre o link **logado no fixdash** e clica em
**Confirmar** (`src/app/(app)/mcp/confirmar/[codigo]/page.jsx`). **Por quê:** no 1º teste
real (2026-12-17) a IA chamou a ferramenta de confirmar 3 s depois de preparar, sem
perguntar — instrução na descrição da ferramenta não é garantia. Agora o banco recusa a
confirmação vinda de token OAuth (`mcp_baixa_mensalidades_confirmar` e `_ver` checam
`client_id`; o hook também não as lista).

Regras no banco (`20261217_mcp_baixa_mensalidades.sql`, `20261217_mcp_desliga_confirmar.sql`,
`20261217_mcp_confirmar_no_site.sql`): funções `SECURITY INVOKER` + checagem explícita de
`is_admin_or_finance_write` e `tenant_can_write()`; `mcp_audit_log` só aceita inserção e
guarda o `client_id` de quem preparou + `confirmado_no_site`. Mensagens `P0001` começando
com `MCP: ` chegam ao usuário; outros erros seguem genéricos. Desfazer: reabrir a
mensalidade na tela Mensalidades.

As de leitura são marcadas `readOnlyHint: true`; as de escrita, `readOnlyHint: false`. Nenhuma devolve CPF, e-mail, endereço, data de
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

- **API de dados — LISTA FECHADA** (desde `20261217_mcp_lista_fechada.sql`): a função
  `public.mcp_somente_leitura()` roda antes de toda requisição REST
  (`pgrst.db_pre_request`). Para tokens OAuth só passam:
  - `GET`/`HEAD /rpc/<função>` se a função estiver na lista `c_leitura` do hook
    (hoje: `fin_resumo_mes`, `mcp_contas_do_dia`, `mcp_mensalidades_do_mes`,
    `mcp_alunos_ativos`). RPC via GET roda em transação READ ONLY;
  - `GET`/`HEAD`/`POST /mcp_call_log` (limite de uso e registro de chamadas).

  Todo o resto — **inclusive ler tabelas direto** (`GET /students` etc.), outras RPCs e
  `/rpc/graphql` — recebe **403** "Clientes OAuth (MCP) só podem usar as funções aprovadas."
  As funções `mcp_*` são `SECURITY INVOKER` (o RLS do usuário vale) e devolvem só as
  colunas que a ferramenta usa.
- **Nova ferramenta = nova função na lista.** Leitura: função `SECURITY INVOKER`, colunas
  mínimas, `revoke` de `anon`, e o nome em `c_leitura`. Escrita (futuro): lista própria,
  `POST`, checagem de permissão (`is_admin_or_*`), `tenant_can_write()`, auditoria e
  confirmação em duas etapas.
- **Storage:** policies RESTRICTIVE em `storage.objects` bloqueiam leitura (fotos de
  alunos), upload, alteração e remoção.
- **Auth API** (`PUT /auth/v1/user` etc.): o próprio Supabase já recusa tokens OAuth.

Validado em produção em 2026-12-14 com um token OAuth real (escritas → 403, leituras → 200)
e com baixa/reabertura de mensalidade no app (sessão normal não é afetada).

**Desfazer em emergência:**
`alter role authenticator reset pgrst.db_pre_request; notify pgrst, 'reload config';`
(desliga o hook inteiro: tokens OAuth voltam a ler e GRAVAR o que o RLS permitir — usar só
por minutos; o ideal é reaplicar a versão anterior da função.)

> **Ordem de deploy da lista fechada:** (A) `20261217_mcp_funcoes_leitura.sql` — só cria
> as funções `mcp_*`; (B) deploy do código (ferramentas usando as RPCs); (C)
> `20261217_mcp_lista_fechada.sql` — liga o bloqueio. Fora dessa ordem, ou o código novo
> chama funções que não existem, ou o código antigo (que lia tabelas) é bloqueado.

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

## Escrita — como acrescentar novas ferramentas

Primeira liberada: baixa de mensalidades (2026-12). Para cada nova escrita: função SQL
`SECURITY INVOKER` com checagem explícita de permissão e de `tenant_can_write()`,
fluxo preparar (MCP) → confirmar **no site** com `mcp_confirmacoes` (a função de confirmar recusa `client_id`), linha em `mcp_audit_log` por registro
alterado, nome na lista `c_escrita` do hook, simulação no banco (transação desfeita) e
teste com token real antes de liberar.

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
9. **Regras de cálculo duplicadas:** o resumo do mês já é único (`fin_resumo_mes`, usado
   pela página Financeiro e pelo MCP). Ainda divergem: `mensalidades_do_mes` filtra por
   `competence_month` e a tela por `due_date` (hoje sem diferença nos dados).
