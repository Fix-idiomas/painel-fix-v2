-- 2026-12-17 — MCP: registrar aula ministrada (conteúdo + presença)
--
-- Mesmo molde da baixa de mensalidades: o MCP só PREPARA e devolve um link; o
-- usuário confirma NO SITE (o banco recusa confirmação vinda de token OAuth).
-- Aula registrada entra no repasse aos professores — por isso a confirmação.
--
-- Leituras novas (lista c_leitura do hook):
--   • mcp_turmas()                     — turmas com professor, grade e alunos ativos
--   • mcp_aulas_da_turma(turma, limite) — últimas aulas: data, duração, conteúdo, presença
-- Escrita (lista c_escrita): mcp_registro_aula_preparar
-- Só no site (fora das listas; recusam client_id):
--   • mcp_confirmacao_ver(codigo) / mcp_confirmacao_confirmar(codigo) — genéricas,
--     despacham pela ação (baixa_mensalidades | registro_aula); a página
--     /mcp/confirmar/<código> passa a usá-las.
--   • mcp_registro_aula_ver / mcp_registro_aula_confirmar
--
-- Regras (as mesmas do site, turmas/[id] → Nova sessão):
--   • quem pode: dono da escola ou o professor da turma (RLS de sessions/attendance);
--   • horário e duração: se não informados, vêm da grade da turma (regra do dia da
--     semana; senão a primeira regra); duração padrão 0,5 h;
--   • headcount_snapshot = alunos ativos na turma; professor = trigger da tabela;
--   • presença: alunos não informados ficam como PRESENTES (mostrado no resumo);
--   • data não futura e até 1 ano atrás; aviso (não bloqueio) se a turma já tem aula
--     no mesmo dia.
--
-- ROLLBACK: reaplicar mcp_somente_leitura() de 20261217_mcp_desliga_confirmar.sql;
-- drop das funções novas.

begin;

-- ---------------------------------------------------------------------------
-- 1) Leituras
-- ---------------------------------------------------------------------------

create or replace function public.mcp_turmas()
returns jsonb
language sql
stable
security invoker
set search_path = public
as $fn$
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', t.id,
           'nome', t.name,
           'professor', te.name,
           'grade', coalesce(t.meeting_rules, '[]'::jsonb),
           'alunos', coalesce((
              select jsonb_agg(jsonb_build_object('id', s.id, 'nome', s.name) order by s.name)
              from turma_members m join students s on s.id = m.student_id
              where m.turma_id = t.id and m.status = 'ativo'), '[]'::jsonb),
           'ultima_aula', (select max((x.date at time zone 'America/Sao_Paulo')::date)
                           from sessions x where x.turma_id = t.id))
         order by t.name), '[]'::jsonb)
  from turmas t
  left join teachers te on te.id = t.teacher_id;
$fn$;

create or replace function public.mcp_aulas_da_turma(p_turma uuid, p_limite integer default 10)
returns jsonb
language plpgsql
stable
security invoker
set search_path = public
as $fn$
declare
  v_lim integer := least(greatest(coalesce(p_limite, 10), 1), 50);
begin
  if p_turma is null then
    raise exception 'MCP: informe a turma.';
  end if;
  return coalesce((
    select jsonb_agg(a order by a->>'data_hora' desc)
    from (
      select jsonb_build_object(
               'id', x.id,
               'data_hora', to_char(x.date at time zone 'America/Sao_Paulo', 'YYYY-MM-DD HH24:MI'),
               'duracao_horas', x.duration_hours,
               'conteudo', x.notes,
               'presentes', (select coalesce(jsonb_agg(s.name order by s.name), '[]'::jsonb)
                             from attendance at join students s on s.id = at.student_id
                             where at.session_id = x.id and at.present),
               'ausentes', (select coalesce(jsonb_agg(s.name order by s.name), '[]'::jsonb)
                            from attendance at join students s on s.id = at.student_id
                            where at.session_id = x.id and not at.present)) a
      from sessions x
      where x.turma_id = p_turma
      order by x.date desc
      limit v_lim) q), '[]'::jsonb);
end;
$fn$;

-- ---------------------------------------------------------------------------
-- 2) Registro de aula: montar o resumo (usado por preparar e ver)
-- ---------------------------------------------------------------------------

-- Monta o resumo a partir do payload salvo. Interna (sem grant para clientes).
create or replace function public._mcp_registro_aula_resumo(p_payload jsonb)
returns jsonb
language plpgsql
stable
security invoker
set search_path = public
as $fn$
declare
  v_turma   uuid := (p_payload ->> 'turma_id')::uuid;
  v_inicio  timestamptz := (p_payload ->> 'inicio')::timestamptz;
  v_dia     date := ((p_payload ->> 'inicio')::timestamptz at time zone 'America/Sao_Paulo')::date;
  v_nome    text;
  v_prof    text;
  v_pres    jsonb;
  v_dupl    integer;
  v_avisos  jsonb := '[]'::jsonb;
begin
  select t.name, te.name into v_nome, v_prof
  from turmas t left join teachers te on te.id = t.teacher_id
  where t.id = v_turma;

  -- presença: todos os alunos ativos; os informados com o que foi dito, os demais presentes (padrão)
  select coalesce(jsonb_agg(jsonb_build_object(
           'aluno_id', s.id, 'aluno', s.name,
           'presente', coalesce((inf ->> 'presente')::boolean, true),
           'observacao', nullif(inf ->> 'observacao', ''),
           'informado', inf is not null) order by s.name), '[]'::jsonb)
    into v_pres
  from turma_members m
  join students s on s.id = m.student_id
  left join lateral (
    select e from jsonb_array_elements(coalesce(p_payload -> 'presencas', '[]'::jsonb)) e
    where (e ->> 'aluno_id')::uuid = s.id limit 1) li(inf) on true
  where m.turma_id = v_turma and m.status = 'ativo';

  select count(*) into v_dupl from sessions x
  where x.turma_id = v_turma and (x.date at time zone 'America/Sao_Paulo')::date = v_dia;
  if v_dupl > 0 then
    v_avisos := v_avisos || to_jsonb(format('A turma já tem %s aula(s) registrada(s) em %s. Confira para não registrar em dobro.',
                                            v_dupl, to_char(v_dia, 'DD/MM/YYYY')));
  end if;

  return jsonb_build_object(
    'turma_id', v_turma,
    'turma', v_nome,
    'professor', v_prof,
    'data', v_dia,
    'hora', to_char(v_inicio at time zone 'America/Sao_Paulo', 'HH24:MI'),
    'duracao_horas', (p_payload ->> 'duracao_horas')::numeric,
    'conteudo', p_payload ->> 'conteudo',
    'presencas', v_pres,
    'avisos', v_avisos
  );
end;
$fn$;

revoke all on function public._mcp_registro_aula_resumo(jsonb) from public, anon, authenticated;
grant execute on function public._mcp_registro_aula_resumo(jsonb) to authenticated;
-- (precisa de execute para ser chamada de dentro das funções INVOKER; o hook não a lista,
--  então o token OAuth não a chama direto — e ela só lê o que o RLS já deixa ler.)

create or replace function public.mcp_registro_aula_preparar(
  p_turma uuid,
  p_data date,
  p_hora text default null,
  p_duracao_horas numeric default null,
  p_conteudo text default null,
  p_presencas jsonb default null
)
returns jsonb
language plpgsql
volatile
security invoker
set search_path = public
as $fn$
declare
  v_tenant  uuid := current_tenant_id();
  v_hoje    date := (now() at time zone 'America/Sao_Paulo')::date;
  v_turma   turmas%rowtype;
  v_regra   jsonb;
  v_hora    text;
  v_dur     numeric;
  v_inicio  timestamptz;
  v_e       jsonb;
  v_payload jsonb;
  v_codigo  uuid;
  v_expira  timestamptz := now() + interval '15 minutes';
begin
  if v_tenant is null then
    raise exception 'MCP: sessão sem escola.';
  end if;
  if not tenant_can_write() then
    raise exception 'MCP: a assinatura da escola não permite alterações no momento.';
  end if;

  select * into v_turma from turmas where id = p_turma;
  if not found then
    raise exception 'MCP: turma não encontrada.';
  end if;
  if not (is_owner_current_tenant() or v_turma.teacher_id = current_teacher_id()) then
    raise exception 'MCP: só o dono da escola ou o professor da turma registra aulas.';
  end if;

  if p_data is null then
    raise exception 'MCP: informe a data da aula.';
  end if;
  if p_data > v_hoje then
    raise exception 'MCP: a data da aula não pode ser futura.';
  end if;
  if p_data < v_hoje - 366 then
    raise exception 'MCP: a data da aula não pode ser de mais de 1 ano atrás.';
  end if;

  -- grade da turma: regra do dia da semana (0 = domingo, como no site); senão a primeira
  select r into v_regra from jsonb_array_elements(coalesce(v_turma.meeting_rules, '[]'::jsonb)) r
   where (r ->> 'weekday')::int = extract(dow from p_data)::int limit 1;
  if v_regra is null then
    select r into v_regra from jsonb_array_elements(coalesce(v_turma.meeting_rules, '[]'::jsonb)) r
     where r ? 'time' limit 1;
  end if;

  v_hora := coalesce(nullif(trim(p_hora), ''), v_regra ->> 'time');
  if v_hora is null then
    raise exception 'MCP: a turma não tem horário na grade; informe o horário (HH:MM).';
  end if;
  if v_hora !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' then
    raise exception 'MCP: horário inválido; use HH:MM (ex.: 08:30).';
  end if;

  v_dur := coalesce(p_duracao_horas, (v_regra ->> 'duration_hours')::numeric, 0.5);
  if v_dur <= 0 or v_dur > 8 then
    raise exception 'MCP: duração deve ser maior que 0 e no máximo 8 horas.';
  end if;

  if p_conteudo is not null and length(p_conteudo) > 2000 then
    raise exception 'MCP: conteúdo muito longo (máximo 2000 caracteres).';
  end if;

  if p_presencas is not null then
    if jsonb_typeof(p_presencas) <> 'array' or jsonb_array_length(p_presencas) > 100 then
      raise exception 'MCP: presenças devem ser uma lista (máximo 100).';
    end if;
    for v_e in select * from jsonb_array_elements(p_presencas) loop
      if not exists (select 1 from turma_members m
                      where m.turma_id = p_turma and m.status = 'ativo'
                        and m.student_id::text = (v_e ->> 'aluno_id')) then
        raise exception 'MCP: aluno % não é aluno ativo desta turma.', coalesce(v_e ->> 'aluno_id', '(vazio)');
      end if;
      if length(coalesce(v_e ->> 'observacao', '')) > 300 then
        raise exception 'MCP: observação de presença muito longa (máximo 300 caracteres).';
      end if;
    end loop;
  end if;

  v_inicio := (p_data + v_hora::time) at time zone 'America/Sao_Paulo';
  if v_inicio > now() + interval '1 hour' then
    raise exception 'MCP: o horário da aula ainda não chegou.';
  end if;

  v_payload := jsonb_build_object(
    'turma_id', p_turma,
    'inicio', v_inicio,
    'duracao_horas', v_dur,
    'conteudo', coalesce(p_conteudo, ''),
    'presencas', coalesce(p_presencas, '[]'::jsonb));

  insert into mcp_confirmacoes (acao, payload, expira_em, client_id)
  values ('registro_aula', v_payload, v_expira, nullif(auth.jwt() ->> 'client_id', ''))
  returning id into v_codigo;

  return _mcp_registro_aula_resumo(v_payload)
         || jsonb_build_object('codigo_confirmacao', v_codigo, 'expira_em', v_expira);
end;
$fn$;

create or replace function public.mcp_registro_aula_ver(p_codigo uuid)
returns jsonb
language plpgsql
stable
security invoker
set search_path = public
as $fn$
declare
  v_conf mcp_confirmacoes%rowtype;
begin
  if nullif(auth.jwt() ->> 'client_id', '') is not null then
    raise exception 'MCP: a confirmação só pode ser vista no fixdash, com você logado.';
  end if;
  select * into v_conf from mcp_confirmacoes where id = p_codigo and acao = 'registro_aula';
  if not found then
    raise exception 'MCP: código de confirmação inválido.';
  end if;
  return _mcp_registro_aula_resumo(v_conf.payload) || jsonb_build_object(
    'estado', case when v_conf.usado_em is not null then 'usado'
                   when v_conf.expira_em < now() then 'expirado'
                   else 'pendente' end,
    'criado_em', v_conf.created_at,
    'expira_em', v_conf.expira_em,
    'usado_em', v_conf.usado_em);
end;
$fn$;

create or replace function public.mcp_registro_aula_confirmar(p_codigo uuid)
returns jsonb
language plpgsql
volatile
security invoker
set search_path = public
as $fn$
declare
  v_conf    mcp_confirmacoes%rowtype;
  v_resumo  jsonb;
  v_turma   turmas%rowtype;
  v_sessao  uuid;
  v_p       jsonb;
  v_n       integer := 0;
begin
  if nullif(auth.jwt() ->> 'client_id', '') is not null then
    raise exception 'MCP: a confirmação só pode ser feita no fixdash, com você logado.';
  end if;
  if not tenant_can_write() then
    raise exception 'MCP: a assinatura da escola não permite alterações no momento.';
  end if;

  select * into v_conf from mcp_confirmacoes
   where id = p_codigo and acao = 'registro_aula'
   for update;
  if not found then
    raise exception 'MCP: código de confirmação inválido.';
  end if;
  if v_conf.usado_em is not null then
    raise exception 'MCP: este código já foi usado; nada foi registrado de novo.';
  end if;
  if v_conf.expira_em < now() then
    raise exception 'MCP: o código de confirmação expirou; prepare o registro de novo.';
  end if;

  select * into v_turma from turmas where id = (v_conf.payload ->> 'turma_id')::uuid;
  if not found then
    raise exception 'MCP: turma não encontrada.';
  end if;
  if not (is_owner_current_tenant() or v_turma.teacher_id = current_teacher_id()) then
    raise exception 'MCP: só o dono da escola ou o professor da turma registra aulas.';
  end if;

  update mcp_confirmacoes set usado_em = now() where id = v_conf.id;

  v_resumo := _mcp_registro_aula_resumo(v_conf.payload);

  insert into sessions (turma_id, date, duration_hours, notes, headcount_snapshot)
  values (v_turma.id,
          (v_conf.payload ->> 'inicio')::timestamptz,
          (v_conf.payload ->> 'duracao_horas')::numeric,
          coalesce(v_conf.payload ->> 'conteudo', ''),
          jsonb_array_length(v_resumo -> 'presencas'))
  returning id into v_sessao;

  for v_p in select * from jsonb_array_elements(v_resumo -> 'presencas') loop
    insert into attendance (session_id, student_id, present, note)
    values (v_sessao, (v_p ->> 'aluno_id')::uuid, (v_p ->> 'presente')::boolean, coalesce(v_p ->> 'observacao', ''));
    v_n := v_n + 1;
  end loop;

  insert into mcp_audit_log (client_id, acao, tabela, registro_id, antes, depois)
  values (v_conf.client_id, 'registro_aula', 'sessions', v_sessao, null,
          jsonb_build_object('turma_id', v_turma.id, 'inicio', v_conf.payload ->> 'inicio',
                             'duracao_horas', v_conf.payload ->> 'duracao_horas',
                             'presencas', v_n, 'confirmado_no_site', true, 'codigo', v_conf.id));

  return jsonb_build_object(
    'sessao_id', v_sessao,
    'turma', v_resumo ->> 'turma',
    'data', v_resumo ->> 'data',
    'hora', v_resumo ->> 'hora',
    'duracao_horas', (v_conf.payload ->> 'duracao_horas')::numeric,
    'presencas', v_n,
    'presentes', (select count(*) from jsonb_array_elements(v_resumo -> 'presencas') e where (e ->> 'presente')::boolean));
end;
$fn$;

-- ---------------------------------------------------------------------------
-- 3) Genéricas para a página de confirmação (só no site)
-- ---------------------------------------------------------------------------

create or replace function public.mcp_confirmacao_ver(p_codigo uuid)
returns jsonb
language plpgsql
stable
security invoker
set search_path = public
as $fn$
declare
  v_acao text;
begin
  if nullif(auth.jwt() ->> 'client_id', '') is not null then
    raise exception 'MCP: a confirmação só pode ser vista no fixdash, com você logado.';
  end if;
  select acao into v_acao from mcp_confirmacoes where id = p_codigo;
  if v_acao = 'baixa_mensalidades' then
    return mcp_baixa_mensalidades_ver(p_codigo) || jsonb_build_object('acao', v_acao);
  elsif v_acao = 'registro_aula' then
    return mcp_registro_aula_ver(p_codigo) || jsonb_build_object('acao', v_acao);
  end if;
  raise exception 'MCP: código de confirmação inválido.';
end;
$fn$;

create or replace function public.mcp_confirmacao_confirmar(p_codigo uuid)
returns jsonb
language plpgsql
volatile
security invoker
set search_path = public
as $fn$
declare
  v_acao text;
begin
  if nullif(auth.jwt() ->> 'client_id', '') is not null then
    raise exception 'MCP: a confirmação só pode ser feita no fixdash, com você logado.';
  end if;
  select acao into v_acao from mcp_confirmacoes where id = p_codigo;
  if v_acao = 'baixa_mensalidades' then
    return mcp_baixa_mensalidades_confirmar(p_codigo) || jsonb_build_object('acao', v_acao);
  elsif v_acao = 'registro_aula' then
    return mcp_registro_aula_confirmar(p_codigo) || jsonb_build_object('acao', v_acao);
  end if;
  raise exception 'MCP: código de confirmação inválido.';
end;
$fn$;

revoke all on function public.mcp_turmas() from public, anon;
revoke all on function public.mcp_aulas_da_turma(uuid, integer) from public, anon;
revoke all on function public.mcp_registro_aula_preparar(uuid, date, text, numeric, text, jsonb) from public, anon;
revoke all on function public.mcp_registro_aula_ver(uuid) from public, anon;
revoke all on function public.mcp_registro_aula_confirmar(uuid) from public, anon;
revoke all on function public.mcp_confirmacao_ver(uuid) from public, anon;
revoke all on function public.mcp_confirmacao_confirmar(uuid) from public, anon;
grant execute on function public.mcp_turmas() to authenticated;
grant execute on function public.mcp_aulas_da_turma(uuid, integer) to authenticated;
grant execute on function public.mcp_registro_aula_preparar(uuid, date, text, numeric, text, jsonb) to authenticated;
grant execute on function public.mcp_registro_aula_ver(uuid) to authenticated;
grant execute on function public.mcp_registro_aula_confirmar(uuid) to authenticated;
grant execute on function public.mcp_confirmacao_ver(uuid) to authenticated;
grant execute on function public.mcp_confirmacao_confirmar(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- 4) Hook: novas leituras e a nova escrita
-- ---------------------------------------------------------------------------

create or replace function public.mcp_somente_leitura()
returns void
language plpgsql
stable
set search_path = ''
as $fn$
declare
  -- Funções que o MCP pode LER (GET /rpc/<nome>). Acrescentar aqui, uma a uma.
  c_leitura constant text[] := array[
    'fin_resumo_mes',
    'mcp_contas_do_dia',
    'mcp_mensalidades_do_mes',
    'mcp_alunos_ativos',
    'mcp_turmas',
    'mcp_aulas_da_turma'
  ];
  -- Funções que o MCP pode chamar para PREPARAR escritas (POST /rpc/<nome>).
  -- Nenhuma grava dado de negócio: só criam um pedido que o usuário confirma NO SITE.
  c_escrita constant text[] := array[
    'mcp_baixa_mensalidades_preparar',
    'mcp_registro_aula_preparar'
  ];
  v_claims text := nullif(current_setting('request.jwt.claims', true), '');
  v_method text;
  v_path   text;
begin
  if v_claims is null or nullif(v_claims::jsonb ->> 'client_id', '') is null then
    return;                                   -- sessão do app / anon / service role
  end if;

  v_method := upper(coalesce(current_setting('request.method', true), ''));
  v_path   := coalesce(current_setting('request.path', true), '');

  if v_path = '/mcp_call_log' and v_method in ('GET', 'HEAD', 'POST') then
    return;
  end if;

  if v_path like '/rpc/%' then
    if v_method in ('GET', 'HEAD') and substr(v_path, 6) = any (c_leitura) then
      return;
    end if;
    if v_method = 'POST' and substr(v_path, 6) = any (c_escrita) then
      return;
    end if;
  end if;

  raise exception 'Clientes OAuth (MCP) só podem usar as funções aprovadas.'
    using errcode = '42501';
end;
$fn$;

commit;

notify pgrst, 'reload config';
