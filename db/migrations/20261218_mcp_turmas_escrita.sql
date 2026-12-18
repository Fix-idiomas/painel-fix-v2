-- 2026-12-18 — MCP: mudar a grade de uma turma e trocar aluno de turma
--
-- Mesmo molde das outras escritas: o MCP só PREPARA e devolve um link; o
-- usuário confirma NO SITE (o banco recusa ver/confirmar vindo de token OAuth).
--
-- Escritas (c_escrita, só preparam):
--   • mcp_grade_turma_preparar(turma, grade)
--       grade = [{dia_semana 0–6 (0=domingo), hora "HH:MM", duracao_horas}], 1 a 7 itens.
--       Na confirmação, só grava se a grade ainda for a mesma de quando foi
--       preparado (senão pede para preparar de novo).
--   • mcp_troca_turma_preparar(aluno, turma_destino, turma_origem)
--       Sai da origem (se informada) e entra no destino. Sem origem = só inclui.
-- Só no site: *_ver / *_confirmar + despacho nas genéricas mcp_confirmacao_*.
--
-- Regras (as do site): só o dono/admin da escola (RLS de turmas/turma_members) e
-- assinatura com escrita (tenant_can_write). Avisos (não bloqueiam): conflito de
-- horário com outras turmas do professor ou dos alunos, turma lotada, turma de
-- origem que fica sem alunos. Aulas já registradas e presenças não mudam.
--
-- ROLLBACK: reaplicar mcp_somente_leitura() de 20261218_mcp_leituras_administrativas.sql
-- e mcp_confirmacao_ver/_confirmar de 20261217_mcp_gastos_outras_receitas.sql;
-- drop das funções novas.

begin;

-- ---------------------------------------------------------------------------
-- 0) Utilitários
-- ---------------------------------------------------------------------------

create or replace function public._mcp_checa_turmas_escrita()
returns void
language plpgsql
stable
security invoker
set search_path = public
as $fn$
begin
  if current_tenant_id() is null then
    raise exception 'MCP: sessão sem escola.';
  end if;
  if not tenant_can_write() then
    raise exception 'MCP: a assinatura da escola não permite alterações no momento.';
  end if;
  if not is_owner_current_tenant() then
    raise exception 'MCP: só o dono da escola altera turmas pelo assistente.';
  end if;
end;
$fn$;

-- Grade no formato do banco → legível: [{dia_semana, dia, hora, duracao_horas}]
create or replace function public._mcp_grade_legivel(p_regras jsonb)
returns jsonb
language sql
immutable
set search_path = public
as $fn$
  select coalesce(jsonb_agg(jsonb_build_object(
           'dia_semana', (r ->> 'weekday')::int,
           'dia', (array['domingo','segunda','terça','quarta','quinta','sexta','sábado'])[(r ->> 'weekday')::int + 1],
           'hora', r ->> 'time',
           'duracao_horas', (r ->> 'duration_hours')::numeric)
           order by (r ->> 'weekday')::int, r ->> 'time'), '[]'::jsonb)
  from jsonb_array_elements(case when jsonb_typeof(p_regras) = 'array' then p_regras else '[]'::jsonb end) r
  where r ->> 'weekday' ~ '^[0-6]$';
$fn$;

-- Turmas (entre p_turmas, exceto p_ignorar) cujo horário se sobrepõe a p_grade.
create or replace function public._mcp_conflitos_grade(p_grade jsonb, p_turmas uuid[], p_ignorar uuid)
returns jsonb
language sql
stable
security invoker
set search_path = public
as $fn$
  with g as (
    select (x ->> 'weekday')::int d, (x ->> 'time')::time ini,
           (x ->> 'time')::time + make_interval(mins => round(coalesce((x ->> 'duration_hours')::numeric, 1) * 60)::int) fim
      from jsonb_array_elements(p_grade) x
     where x ->> 'weekday' ~ '^[0-6]$' and x ->> 'time' ~ '^\d{1,2}:\d{2}$'
  ), r as (
    select t.id, t.name, (x ->> 'weekday')::int d, (x ->> 'time')::time ini,
           (x ->> 'time')::time + make_interval(mins => round(coalesce((x ->> 'duration_hours')::numeric, 1) * 60)::int) fim
      from turmas t
      cross join lateral jsonb_array_elements(case when jsonb_typeof(t.meeting_rules) = 'array' then t.meeting_rules else '[]'::jsonb end) x
     where t.id = any (p_turmas) and t.id is distinct from p_ignorar
       and x ->> 'weekday' ~ '^[0-6]$' and x ->> 'time' ~ '^\d{1,2}:\d{2}$'
  )
  select coalesce(jsonb_agg(distinct r.name), '[]'::jsonb)
    from r join g on g.d = r.d and r.ini < g.fim and g.ini < r.fim;
$fn$;

-- ---------------------------------------------------------------------------
-- 1) Mudar a grade da turma
-- ---------------------------------------------------------------------------

create or replace function public._mcp_grade_turma_resumo(p_payload jsonb)
returns jsonb
language plpgsql
stable
security invoker
set search_path = public
as $fn$
declare
  v_turma   record;
  v_depois  jsonb := p_payload -> 'depois';
  v_conf_p  jsonb;
  v_conf_a  jsonb;
  v_avisos  jsonb := '[]'::jsonb;
begin
  select t.id, t.name, t.teacher_id, te.name as professor
    into v_turma
    from turmas t left join teachers te on te.id = t.teacher_id
   where t.id = (p_payload ->> 'turma_id')::uuid;

  if v_turma.teacher_id is not null then
    v_conf_p := _mcp_conflitos_grade(v_depois,
                  array(select id from turmas where teacher_id = v_turma.teacher_id), v_turma.id);
    if jsonb_array_length(v_conf_p) > 0 then
      v_avisos := v_avisos || to_jsonb(format('O professor já tem aula nesse horário em: %s.',
                    (select string_agg(x, ', ') from jsonb_array_elements_text(v_conf_p) x)));
    end if;
  end if;

  v_conf_a := _mcp_conflitos_grade(v_depois,
                array(select tm2.turma_id from turma_members tm
                        join turma_members tm2 on tm2.student_id = tm.student_id and tm2.status = 'ativo'
                       where tm.turma_id = v_turma.id and tm.status = 'ativo'), v_turma.id);
  if jsonb_array_length(v_conf_a) > 0 then
    v_avisos := v_avisos || to_jsonb(format('Aluno(s) desta turma já têm aula nesse horário em: %s.',
                  (select string_agg(x, ', ') from jsonb_array_elements_text(v_conf_a) x)));
  end if;

  return jsonb_build_object(
    'turma_id', v_turma.id,
    'turma', v_turma.name,
    'professor', v_turma.professor,
    'alunos', (select coalesce(jsonb_agg(s.name order by s.name), '[]'::jsonb)
                 from turma_members tm join students s on s.id = tm.student_id
                where tm.turma_id = v_turma.id and tm.status = 'ativo' and s.status = 'ativo'),
    'grade_antes', _mcp_grade_legivel(p_payload -> 'antes'),
    'grade_depois', _mcp_grade_legivel(v_depois),
    'avisos', v_avisos);
end;
$fn$;

create or replace function public.mcp_grade_turma_preparar(p_turma uuid, p_grade jsonb)
returns jsonb
language plpgsql
volatile
security invoker
set search_path = public
as $fn$
declare
  v_turma  turmas%rowtype;
  v_e      jsonb;
  v_dia    integer;
  v_hora   text;
  v_dur    numeric;
  v_nova   jsonb := '[]'::jsonb;
  v_atual  jsonb;
  v_payload jsonb;
  v_codigo uuid;
  v_expira timestamptz := now() + interval '15 minutes';
begin
  perform _mcp_checa_turmas_escrita();

  select * into v_turma from turmas where id = p_turma;
  if not found then
    raise exception 'MCP: turma não encontrada.';
  end if;

  if p_grade is null or jsonb_typeof(p_grade) <> 'array'
     or jsonb_array_length(p_grade) < 1 or jsonb_array_length(p_grade) > 7 then
    raise exception 'MCP: informe a grade com 1 a 7 horários (dia da semana, hora e duração).';
  end if;

  for v_e in select * from jsonb_array_elements(p_grade) loop
    if jsonb_typeof(v_e) <> 'object' or coalesce(v_e ->> 'dia_semana', '') !~ '^[0-6]$' then
      raise exception 'MCP: dia da semana deve ser de 0 (domingo) a 6 (sábado).';
    end if;
    v_dia := (v_e ->> 'dia_semana')::int;
    v_hora := v_e ->> 'hora';
    if coalesce(v_hora, '') !~ '^([01]\d|2[0-3]):[0-5]\d$' then
      raise exception 'MCP: horário inválido; use HH:MM (ex.: 08:30).';
    end if;
    begin
      v_dur := (v_e ->> 'duracao_horas')::numeric;
    exception when others then
      v_dur := null;
    end;
    if v_dur is null or v_dur <= 0 or v_dur > 8 then
      raise exception 'MCP: duração deve ser maior que 0 e no máximo 8 horas.';
    end if;
    if exists (select 1 from jsonb_array_elements(v_nova) x
                where (x ->> 'weekday')::int = v_dia and x ->> 'time' = v_hora) then
      raise exception 'MCP: horário repetido na grade.';
    end if;
    v_nova := v_nova || jsonb_build_array(jsonb_build_object(
                'weekday', v_dia, 'time', v_hora, 'duration_hours', round(v_dur, 2)));
  end loop;

  select coalesce(jsonb_agg(x order by (x ->> 'weekday')::int, x ->> 'time'), '[]'::jsonb)
    into v_nova from jsonb_array_elements(v_nova) x;

  v_atual := coalesce(v_turma.meeting_rules, '[]'::jsonb);
  if _mcp_grade_legivel(v_atual) = _mcp_grade_legivel(v_nova) then
    raise exception 'MCP: a grade informada é igual à atual; nada a mudar.';
  end if;

  v_payload := jsonb_build_object('turma_id', v_turma.id, 'antes', v_atual, 'depois', v_nova);

  insert into mcp_confirmacoes (acao, payload, expira_em, client_id)
  values ('grade_turma', v_payload, v_expira, nullif(auth.jwt() ->> 'client_id', ''))
  returning id into v_codigo;

  return _mcp_grade_turma_resumo(v_payload)
         || jsonb_build_object('codigo_confirmacao', v_codigo, 'expira_em', v_expira);
end;
$fn$;

create or replace function public.mcp_grade_turma_ver(p_codigo uuid)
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
  select * into v_conf from mcp_confirmacoes where id = p_codigo and acao = 'grade_turma';
  if not found then
    raise exception 'MCP: código de confirmação inválido.';
  end if;
  return _mcp_grade_turma_resumo(v_conf.payload) || jsonb_build_object(
    'estado', case when v_conf.usado_em is not null then 'usado'
                   when v_conf.expira_em < now() then 'expirado' else 'pendente' end,
    'criado_em', v_conf.created_at, 'expira_em', v_conf.expira_em, 'usado_em', v_conf.usado_em);
end;
$fn$;

create or replace function public.mcp_grade_turma_confirmar(p_codigo uuid)
returns jsonb
language plpgsql
volatile
security invoker
set search_path = public
as $fn$
declare
  v_conf  mcp_confirmacoes%rowtype;
  v_turma turmas%rowtype;
  p       jsonb;
begin
  if nullif(auth.jwt() ->> 'client_id', '') is not null then
    raise exception 'MCP: a confirmação só pode ser feita no fixdash, com você logado.';
  end if;
  perform _mcp_checa_turmas_escrita();

  select * into v_conf from mcp_confirmacoes
   where id = p_codigo and acao = 'grade_turma' for update;
  if not found then
    raise exception 'MCP: código de confirmação inválido.';
  end if;
  if v_conf.usado_em is not null then
    raise exception 'MCP: este código já foi usado; nada foi alterado de novo.';
  end if;
  if v_conf.expira_em < now() then
    raise exception 'MCP: o código de confirmação expirou; prepare a mudança de novo.';
  end if;

  p := v_conf.payload;
  select * into v_turma from turmas where id = (p ->> 'turma_id')::uuid for update;
  if not found then
    raise exception 'MCP: turma não encontrada.';
  end if;
  if coalesce(v_turma.meeting_rules, '[]'::jsonb) is distinct from (p -> 'antes') then
    raise exception 'MCP: a grade da turma mudou desde que o pedido foi preparado; peça ao assistente para preparar de novo.';
  end if;

  update mcp_confirmacoes set usado_em = now() where id = v_conf.id;
  update turmas set meeting_rules = p -> 'depois' where id = v_turma.id;

  insert into mcp_audit_log (client_id, acao, tabela, registro_id, antes, depois)
  values (v_conf.client_id, 'grade_turma', 'turmas', v_turma.id,
          jsonb_build_object('meeting_rules', p -> 'antes'),
          jsonb_build_object('meeting_rules', p -> 'depois', 'confirmado_no_site', true, 'codigo', v_conf.id));

  return jsonb_build_object('turma', v_turma.name, 'grade', _mcp_grade_legivel(p -> 'depois'));
end;
$fn$;

-- ---------------------------------------------------------------------------
-- 2) Trocar aluno de turma
-- ---------------------------------------------------------------------------

create or replace function public._mcp_troca_turma_valida(p_payload jsonb)
returns void
language plpgsql
stable
security invoker
set search_path = public
as $fn$
declare
  v_aluno   uuid := (p_payload ->> 'aluno_id')::uuid;
  v_origem  uuid := (p_payload ->> 'origem_id')::uuid;
  v_destino uuid := (p_payload ->> 'destino_id')::uuid;
begin
  if not exists (select 1 from students where id = v_aluno) then
    raise exception 'MCP: aluno não encontrado.';
  end if;
  if not exists (select 1 from students where id = v_aluno and status = 'ativo') then
    raise exception 'MCP: o aluno está inativo; reative-o antes de mudar de turma.';
  end if;
  if not exists (select 1 from turmas where id = v_destino) then
    raise exception 'MCP: turma de destino não encontrada.';
  end if;
  if v_origem is not null then
    if v_origem = v_destino then
      raise exception 'MCP: a turma de origem e a de destino são a mesma.';
    end if;
    if not exists (select 1 from turma_members
                    where turma_id = v_origem and student_id = v_aluno and status = 'ativo') then
      raise exception 'MCP: o aluno não está na turma de origem.';
    end if;
  end if;
  if exists (select 1 from turma_members
              where turma_id = v_destino and student_id = v_aluno and status = 'ativo') then
    raise exception 'MCP: o aluno já está na turma de destino.';
  end if;
end;
$fn$;

create or replace function public._mcp_troca_turma_resumo(p_payload jsonb)
returns jsonb
language plpgsql
stable
security invoker
set search_path = public
as $fn$
declare
  v_aluno   uuid := (p_payload ->> 'aluno_id')::uuid;
  v_origem  uuid := (p_payload ->> 'origem_id')::uuid;
  v_destino uuid := (p_payload ->> 'destino_id')::uuid;
  v_dest    record;
  v_ficam   uuid[];
  v_conf    jsonb;
  v_avisos  jsonb := '[]'::jsonb;
  v_n_orig  integer;
begin
  select t.id, t.name, t.capacity, t.meeting_rules, te.name as professor,
         (select count(*) from turma_members tm join students s on s.id = tm.student_id
           where tm.turma_id = t.id and tm.status = 'ativo' and s.status = 'ativo') as alunos
    into v_dest
    from turmas t left join teachers te on te.id = t.teacher_id
   where t.id = v_destino;

  v_ficam := array(select turma_id from turma_members
                    where student_id = v_aluno and status = 'ativo'
                      and turma_id is distinct from v_origem and turma_id <> v_destino);

  if v_dest.capacity is not null and v_dest.alunos >= v_dest.capacity then
    v_avisos := v_avisos || to_jsonb(format('A turma %s já está lotada (%s de %s alunos).',
                  v_dest.name, v_dest.alunos, v_dest.capacity));
  end if;

  v_conf := _mcp_conflitos_grade(coalesce(v_dest.meeting_rules, '[]'::jsonb), v_ficam, v_destino);
  if jsonb_array_length(v_conf) > 0 then
    v_avisos := v_avisos || to_jsonb(format('O horário da nova turma bate com outra turma do aluno: %s.',
                  (select string_agg(x, ', ') from jsonb_array_elements_text(v_conf) x)));
  end if;

  if v_origem is not null then
    select count(*) into v_n_orig
      from turma_members tm join students s on s.id = tm.student_id
     where tm.turma_id = v_origem and tm.status = 'ativo' and s.status = 'ativo' and tm.student_id <> v_aluno;
    if v_n_orig = 0 then
      v_avisos := v_avisos || to_jsonb(format('A turma %s vai ficar sem alunos.',
                    (select name from turmas where id = v_origem)));
    end if;
  elsif cardinality(v_ficam) > 0 then
    v_avisos := v_avisos || to_jsonb('O aluno continua nas turmas atuais (nenhuma turma de origem informada).'::text);
  end if;

  return jsonb_build_object(
    'aluno_id', v_aluno,
    'aluno', (select name from students where id = v_aluno),
    'sai_de', case when v_origem is null then null else (
                select jsonb_build_object('id', t.id, 'turma', t.name, 'professor', te.name,
                                          'grade', _mcp_grade_legivel(t.meeting_rules))
                  from turmas t left join teachers te on te.id = t.teacher_id where t.id = v_origem) end,
    'entra_em', jsonb_build_object('id', v_dest.id, 'turma', v_dest.name, 'professor', v_dest.professor,
                                   'grade', _mcp_grade_legivel(v_dest.meeting_rules),
                                   'alunos_ativos', v_dest.alunos, 'capacidade', v_dest.capacity),
    'turmas_depois', (select coalesce(jsonb_agg(t.name order by t.name), '[]'::jsonb)
                        from turmas t where t.id = any (v_ficam || v_destino)),
    'avisos', v_avisos);
end;
$fn$;

create or replace function public.mcp_troca_turma_preparar(
  p_aluno uuid, p_turma_destino uuid, p_turma_origem uuid default null)
returns jsonb
language plpgsql
volatile
security invoker
set search_path = public
as $fn$
declare
  v_payload jsonb;
  v_codigo  uuid;
  v_expira  timestamptz := now() + interval '15 minutes';
begin
  perform _mcp_checa_turmas_escrita();
  if p_aluno is null or p_turma_destino is null then
    raise exception 'MCP: informe o aluno e a turma de destino.';
  end if;

  v_payload := jsonb_build_object('aluno_id', p_aluno, 'origem_id', p_turma_origem, 'destino_id', p_turma_destino);
  perform _mcp_troca_turma_valida(v_payload);

  insert into mcp_confirmacoes (acao, payload, expira_em, client_id)
  values ('troca_turma', v_payload, v_expira, nullif(auth.jwt() ->> 'client_id', ''))
  returning id into v_codigo;

  return _mcp_troca_turma_resumo(v_payload)
         || jsonb_build_object('codigo_confirmacao', v_codigo, 'expira_em', v_expira);
end;
$fn$;

create or replace function public.mcp_troca_turma_ver(p_codigo uuid)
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
  select * into v_conf from mcp_confirmacoes where id = p_codigo and acao = 'troca_turma';
  if not found then
    raise exception 'MCP: código de confirmação inválido.';
  end if;
  return _mcp_troca_turma_resumo(v_conf.payload) || jsonb_build_object(
    'estado', case when v_conf.usado_em is not null then 'usado'
                   when v_conf.expira_em < now() then 'expirado' else 'pendente' end,
    'criado_em', v_conf.created_at, 'expira_em', v_conf.expira_em, 'usado_em', v_conf.usado_em);
end;
$fn$;

create or replace function public.mcp_troca_turma_confirmar(p_codigo uuid)
returns jsonb
language plpgsql
volatile
security invoker
set search_path = public
as $fn$
declare
  v_conf    mcp_confirmacoes%rowtype;
  p         jsonb;
  v_aluno   uuid;
  v_origem  uuid;
  v_destino uuid;
  v_antes   jsonb;
  v_depois  jsonb;
begin
  if nullif(auth.jwt() ->> 'client_id', '') is not null then
    raise exception 'MCP: a confirmação só pode ser feita no fixdash, com você logado.';
  end if;
  perform _mcp_checa_turmas_escrita();

  select * into v_conf from mcp_confirmacoes
   where id = p_codigo and acao = 'troca_turma' for update;
  if not found then
    raise exception 'MCP: código de confirmação inválido.';
  end if;
  if v_conf.usado_em is not null then
    raise exception 'MCP: este código já foi usado; nada foi alterado de novo.';
  end if;
  if v_conf.expira_em < now() then
    raise exception 'MCP: o código de confirmação expirou; prepare a troca de novo.';
  end if;

  p := v_conf.payload;
  v_aluno := (p ->> 'aluno_id')::uuid;
  v_origem := (p ->> 'origem_id')::uuid;
  v_destino := (p ->> 'destino_id')::uuid;

  -- Revalida no momento da confirmação (algo pode ter mudado no site).
  perform _mcp_troca_turma_valida(p);

  v_antes := (select coalesce(jsonb_agg(turma_id order by turma_id), '[]'::jsonb)
                from turma_members where student_id = v_aluno and status = 'ativo');

  update mcp_confirmacoes set usado_em = now() where id = v_conf.id;

  if v_origem is not null then
    delete from turma_members where turma_id = v_origem and student_id = v_aluno;
  end if;
  insert into turma_members (turma_id, student_id, status)
  values (v_destino, v_aluno, 'ativo')
  on conflict (turma_id, student_id) do update set status = 'ativo';

  v_depois := (select coalesce(jsonb_agg(turma_id order by turma_id), '[]'::jsonb)
                 from turma_members where student_id = v_aluno and status = 'ativo');

  insert into mcp_audit_log (client_id, acao, tabela, registro_id, antes, depois)
  values (v_conf.client_id, 'troca_turma', 'turma_members', v_aluno,
          jsonb_build_object('turmas', v_antes),
          jsonb_build_object('turmas', v_depois, 'origem', v_origem, 'destino', v_destino,
                             'confirmado_no_site', true, 'codigo', v_conf.id));

  return jsonb_build_object(
    'aluno', (select name from students where id = v_aluno),
    'saiu_de', (select name from turmas where id = v_origem),
    'entrou_em', (select name from turmas where id = v_destino));
end;
$fn$;

-- ---------------------------------------------------------------------------
-- 3) Genéricas do site: despacham também as novas ações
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
  elsif v_acao = 'baixa_lancamentos' then
    return mcp_baixa_lancamentos_ver(p_codigo) || jsonb_build_object('acao', v_acao);
  elsif v_acao = 'novo_lancamento' then
    return mcp_lancamento_ver(p_codigo) || jsonb_build_object('acao', v_acao);
  elsif v_acao = 'grade_turma' then
    return mcp_grade_turma_ver(p_codigo) || jsonb_build_object('acao', v_acao);
  elsif v_acao = 'troca_turma' then
    return mcp_troca_turma_ver(p_codigo) || jsonb_build_object('acao', v_acao);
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
  elsif v_acao = 'baixa_lancamentos' then
    return mcp_baixa_lancamentos_confirmar(p_codigo) || jsonb_build_object('acao', v_acao);
  elsif v_acao = 'novo_lancamento' then
    return mcp_lancamento_confirmar(p_codigo) || jsonb_build_object('acao', v_acao);
  elsif v_acao = 'grade_turma' then
    return mcp_grade_turma_confirmar(p_codigo) || jsonb_build_object('acao', v_acao);
  elsif v_acao = 'troca_turma' then
    return mcp_troca_turma_confirmar(p_codigo) || jsonb_build_object('acao', v_acao);
  end if;
  raise exception 'MCP: código de confirmação inválido.';
end;
$fn$;

-- ---------------------------------------------------------------------------
-- 4) Permissões
-- ---------------------------------------------------------------------------

do $g$
declare
  f text;
begin
  foreach f in array array[
    'public._mcp_checa_turmas_escrita()',
    'public._mcp_grade_legivel(jsonb)',
    'public._mcp_conflitos_grade(jsonb, uuid[], uuid)',
    'public._mcp_grade_turma_resumo(jsonb)',
    'public.mcp_grade_turma_preparar(uuid, jsonb)',
    'public.mcp_grade_turma_ver(uuid)',
    'public.mcp_grade_turma_confirmar(uuid)',
    'public._mcp_troca_turma_valida(jsonb)',
    'public._mcp_troca_turma_resumo(jsonb)',
    'public.mcp_troca_turma_preparar(uuid, uuid, uuid)',
    'public.mcp_troca_turma_ver(uuid)',
    'public.mcp_troca_turma_confirmar(uuid)'
  ] loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end
$g$;

-- ---------------------------------------------------------------------------
-- 5) Hook: duas escritas novas (só preparam)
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
    'mcp_aulas_da_turma',
    'mcp_lancamentos',
    'mcp_categorias_gasto',
    'mcp_ficha_aluno',
    'mcp_repasse_professores',
    'mcp_pendencias_cadastro'
  ];
  -- Funções que o MCP pode chamar para PREPARAR escritas (POST /rpc/<nome>).
  -- Nenhuma grava dado de negócio: só criam um pedido que o usuário confirma NO SITE.
  c_escrita constant text[] := array[
    'mcp_baixa_mensalidades_preparar',
    'mcp_registro_aula_preparar',
    'mcp_baixa_lancamentos_preparar',
    'mcp_lancamento_preparar',
    'mcp_grade_turma_preparar',
    'mcp_troca_turma_preparar'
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
