-- Tests of 0002_admin.sql (run after 10_security.sql, which created the users and one revoked certificate).
\set ON_ERROR_STOP on

-- test helper (harness only): a minimal valid snapshot
create or replace function public.t_snap(nm_uk text, nm_en text, prog text default 'Школа продажів', period text default 'ТРАВЕНЬ 2026')
returns jsonb language sql as $$
  select jsonb_build_object(
    'schema', 1,
    'id', 'AAAA-AAAA-AAAA', 'verify_url', 'https://evil.example/phish', 'status', 'revoked',   -- must be overwritten by the server
    'template', jsonb_build_object('key', 'standard', 'version', 1, 'theme', 'smartpeople'),
    'partner_logos', '[]'::jsonb,
    'uk', jsonb_build_object('name', nm_uk, 'program_lines', jsonb_build_array(prog), 'period', period),
    'en', jsonb_build_object('name', nm_en, 'program_lines', jsonb_build_array('Sales School'), 'period', 'MAY 2026'),
    'signers', jsonb_build_array(jsonb_build_object('name_en', 'Test Signer', 'title_en', 'CEO', 'display', 'en')))
$$;

-- ---------- issuing ----------
set role authenticated;
set request.jwt.claim.sub = '00000000-0000-0000-0000-0000000000a2';   -- issuer
select public.issue_certificates(jsonb_build_array(
  jsonb_build_object('snapshot', public.t_snap('ОЛЕНА ШЕВЧЕНКО', 'OLENA SHEVCHENKO'), 'email', 'olena@example.com'),
  jsonb_build_object('snapshot', public.t_snap('МАРІЯ ДЗЮБʼЯК', 'MARIIA DZIUBIAK')),
  jsonb_build_object('snapshot', public.t_snap('ІВАН КОВАЛЬ', 'IVAN KOVAL', 'Інша програма', 'ЛИПЕНЬ 2026'))
))::text as issued \gset
reset role;
select set_config('t.issued', :'issued', false) \gset
do $$
declare r jsonb := current_setting('t.issued')::jsonb; a jsonb; n int; snap jsonb;
begin
  if jsonb_array_length(r) <> 3 then raise exception 'FAIL: batch size'; end if;
  for a in select * from jsonb_array_elements(r) loop
    if a->>'id' !~ '^[A-HJKMNP-Z2-9]{4}-[A-HJKMNP-Z2-9]{4}-[A-HJKMNP-Z2-9]{4}$' then raise exception 'FAIL: bad id %', a; end if;
    if a->>'verify_url' <> 'https://check.smartpeople.ua/' || (a->>'id') then raise exception 'FAIL: verify_url not server-made: %', a; end if;
    select c.snapshot into snap from public.certificates c where c.id = a->>'id';
    if snap->>'id' <> a->>'id' or snap->>'verify_url' <> a->>'verify_url' or snap->>'status' <> 'valid' then
      raise exception 'FAIL: client-supplied id/url/status were not overwritten: %', snap;
    end if;
  end loop;
  select count(*) into n from public.certificates where created_by = '00000000-0000-0000-0000-0000000000a2';
  if n <> 4 then raise exception 'FAIL: created_by / count (%)', n; end if;
  select count(*) into n from public.audit_log where action = 'issue';
  if n <> 4 then raise exception 'FAIL: audit rows for issue = %', n; end if;
end $$;

-- who may issue
do $$ declare ok boolean; begin
  -- viewer
  perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a1', true);
  set local role authenticated;
  begin perform public.issue_certificates(jsonb_build_array(jsonb_build_object('snapshot', public.t_snap('Х', 'X'))));
        raise exception 'FAIL: viewer issued';
  exception when insufficient_privilege then null; end;
  -- user without role
  perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a4', true);
  begin perform public.issue_certificates(jsonb_build_array(jsonb_build_object('snapshot', public.t_snap('Х', 'X'))));
        raise exception 'FAIL: non-staff issued';
  exception when insufficient_privilege then null; end;
  begin perform public.search_certificates('x'); raise exception 'FAIL: non-staff searched';
  exception when insufficient_privilege then null; end;
  reset role;
  -- anon
  set local role anon;
  begin perform public.issue_certificates('[]'); raise exception 'FAIL: anon issued';
  exception when insufficient_privilege then null; end;
  begin perform public.search_certificates('x'); raise exception 'FAIL: anon searched';
  exception when insufficient_privilege then null; end;
  begin perform public.my_access(); raise exception 'FAIL: anon my_access';
  exception when insufficient_privilege then null; end;
  begin perform public.revoke_certificate('AAAA-AAAA-AAAA'); raise exception 'FAIL: anon revoke';
  exception when insufficient_privilege then null; end;
  begin perform public._issue_one('{}'); raise exception 'FAIL: anon can call internal function';
  exception when insufficient_privilege then null; end;
  reset role;
end $$;

-- validation and atomicity
set role authenticated;
set request.jwt.claim.sub = '00000000-0000-0000-0000-0000000000a2';
do $$
declare before_n int; after_n int; s jsonb;
  procedure_ok boolean;
begin
  select count(*) into before_n from public.certificates;
  -- one bad item spoils the whole batch
  begin
    perform public.issue_certificates(jsonb_build_array(
      jsonb_build_object('snapshot', public.t_snap('ВАЛІДНИЙ', 'VALID')),
      jsonb_build_object('snapshot', public.t_snap('', 'NO NAME'))));
    raise exception 'FAIL: empty name accepted';
  exception when raise_exception then if sqlerrm like 'FAIL%' then raise; end if; end;
  select count(*) into after_n from public.certificates;
  if after_n <> before_n then raise exception 'FAIL: batch was not atomic'; end if;
  -- external logo URL is refused
  s := jsonb_set(public.t_snap('ЛОГО', 'LOGO'), '{partner_logos}', '[{"src":"https://tracker.example/p.png","alt":"x"}]');
  begin perform public.issue_certificates(jsonb_build_array(jsonb_build_object('snapshot', s))); raise exception 'FAIL: external logo accepted';
  exception when raise_exception then if sqlerrm like 'FAIL%' then raise; end if; end;
  -- inline logo is fine
  s := jsonb_set(public.t_snap('ЛОГО', 'LOGO'), '{partner_logos}', '[{"src":"data:image/png;base64,iVBORw0KGgo=","alt":"x"}]');
  perform public.issue_certificates(jsonb_build_array(jsonb_build_object('snapshot', s)));
  -- too many signers
  s := jsonb_set(public.t_snap('ПІДПИСИ', 'SIGNERS'), '{signers}', '[{"name_en":"a","title_en":"b"},{"name_en":"a","title_en":"b"},{"name_en":"a","title_en":"b"},{"name_en":"a","title_en":"b"}]');
  begin perform public.issue_certificates(jsonb_build_array(jsonb_build_object('snapshot', s))); raise exception 'FAIL: 4 signers accepted';
  exception when raise_exception then if sqlerrm like 'FAIL%' then raise; end if; end;
  -- bad e-mail, empty batch, wrong schema
  begin perform public.issue_certificates(jsonb_build_array(jsonb_build_object('snapshot', public.t_snap('A', 'A'), 'email', 'not-an-email'))); raise exception 'FAIL: bad email';
  exception when raise_exception then if sqlerrm like 'FAIL%' then raise; end if; end;
  begin perform public.issue_certificates('[]'); raise exception 'FAIL: empty batch';
  exception when raise_exception then if sqlerrm like 'FAIL%' then raise; end if; end;
  begin perform public.issue_certificates(jsonb_build_array(jsonb_build_object('snapshot', jsonb_set(public.t_snap('A', 'A'), '{schema}', '2')))); raise exception 'FAIL: schema 2';
  exception when raise_exception then if sqlerrm like 'FAIL%' then raise; end if; end;
end $$;

-- ---------- search ----------
set request.jwt.claim.sub = '00000000-0000-0000-0000-0000000000a1';   -- viewer
do $$
declare n int; id1 text;
begin
  select count(*) into n from public.search_certificates('дзюбʼяк');        if n <> 1 then raise exception 'FAIL: modifier apostrophe search (%)', n; end if;
  select count(*) into n from public.search_certificates('Дзюб''як');       if n <> 1 then raise exception 'FAIL: ASCII apostrophe search (%)', n; end if;
  select count(*) into n from public.search_certificates('дзюб’як');        if n <> 1 then raise exception 'FAIL: curly apostrophe search (%)', n; end if;
  select count(*) into n from public.search_certificates('шевченко олена');   if n <> 1 then raise exception 'FAIL: word order (%)', n; end if;
  select count(*) into n from public.search_certificates('OLENA shevch');     if n <> 1 then raise exception 'FAIL: english partial (%)', n; end if;
  select count(*) into n from public.search_certificates('olena@example');    if n <> 1 then raise exception 'FAIL: email search (%)', n; end if;
  select count(*) into n from public.search_certificates('Інша програма');    if n <> 1 then raise exception 'FAIL: programme search (%)', n; end if;
  select count(*) into n from public.search_certificates('%');                if n <> 0 then raise exception 'FAIL: wildcard matched % rows', n; end if;
  select count(*) into n from public.search_certificates('_');                if n <> 0 then raise exception 'FAIL: underscore matched % rows', n; end if;
  select count(*) into n from public.search_certificates('');                 if n < 5 then raise exception 'FAIL: empty query should list latest (%)', n; end if;
  select count(*) into n from public.search_certificates('', 2);              if n <> 2 then raise exception 'FAIL: limit (%)', n; end if;
  select s.id into id1 from public.search_certificates('Ковальенко') s;       -- no such person
  if id1 is not null then raise exception 'FAIL: phantom match'; end if;
  select s.id into id1 from public.search_certificates('коваль') s;
  select count(*) into n from public.search_certificates(' ' || lower(id1) || ' '); if n <> 1 then raise exception 'FAIL: search by id (lower, spaces)'; end if;
  select count(*) into n from public.search_certificates(replace(id1, '-', ''));   if n <> 1 then raise exception 'FAIL: search by id without dashes'; end if;
end $$;

-- duplicates
do $$
declare d jsonb;
begin
  d := public.find_duplicates('[{"name_uk":"олена шевченко","program_uk":"Школа продажів","period_uk":"ТРАВЕНЬ 2026"},
                                {"name_uk":"ОЛЕНА ШЕВЧЕНКО","program_uk":"Інша","period_uk":"ТРАВЕНЬ 2026"},
                                {"name_uk":"НОВА ЛЮДИНА","program_uk":"Школа продажів","period_uk":"ТРАВЕНЬ 2026"}]');
  if jsonb_array_length(d) <> 1 or (d->0->>'index')::int <> 0 then raise exception 'FAIL: duplicates wrong: %', d; end if;
end $$;
reset role;

-- ---------- revoke / reinstate / replace ----------
select c.id as rid from public.certificates c where c.holder_name_en = 'MARIIA DZIUBIAK' \gset
select c.id as oid from public.certificates c where c.holder_name_en = 'OLENA SHEVCHENKO' \gset

set role authenticated;
set request.jwt.claim.sub = '00000000-0000-0000-0000-0000000000a2';   -- issuer cannot revoke or replace
do $$ begin
  begin perform public.revoke_certificate((select id from public.certificates where holder_name_en = 'MARIIA DZIUBIAK'), 'x'); raise exception 'FAIL: issuer revoked';
  exception when insufficient_privilege then null; end;
  begin perform public.replace_certificate((select id from public.certificates where holder_name_en = 'MARIIA DZIUBIAK'),
                jsonb_build_object('snapshot', public.t_snap('A', 'A'))); raise exception 'FAIL: issuer replaced';
  exception when insufficient_privilege then null; end;
end $$;

set request.jwt.claim.sub = '00000000-0000-0000-0000-0000000000a3';   -- admin
select public.revoke_certificate(:'rid', '  duplicate issue  ');
do $$ declare c record; begin
  select * into c from public.certificates where holder_name_en = 'MARIIA DZIUBIAK';
  if c.status <> 'revoked' or c.revoked_at is null or c.revoked_reason <> 'duplicate issue' then raise exception 'FAIL: revoke fields %', c; end if;
  begin perform public.revoke_certificate(c.id); raise exception 'FAIL: revoked twice';
  exception when raise_exception then if sqlerrm like 'FAIL%' then raise; end if; end;
  begin perform public.replace_certificate(c.id, jsonb_build_object('snapshot', public.t_snap('A', 'A'))); raise exception 'FAIL: replaced a revoked one';
  exception when raise_exception then if sqlerrm like 'FAIL%' then raise; end if; end;
end $$;
select public.reinstate_certificate(:'rid');
do $$ declare c record; begin
  select * into c from public.certificates where holder_name_en = 'MARIIA DZIUBIAK';
  if c.status <> 'valid' or c.revoked_at is not null or c.revoked_reason is not null then raise exception 'FAIL: reinstate fields %', c; end if;
end $$;

select public.replace_certificate(:'oid', jsonb_build_object('snapshot', public.t_snap('ОЛЕНА ШЕВЧЕНКО-СМІТ', 'OLENA SHEVCHENKO-SMITH'), 'email', 'olena@example.com'))->>'id' as nid \gset
select set_config('t.nid', :'nid', false) \gset
do $$ declare c record; begin
  select * into c from public.certificates where holder_name_en = 'OLENA SHEVCHENKO';
  if c.status <> 'superseded' or c.superseded_by is distinct from current_setting('t.nid') then raise exception 'FAIL: supersede fields %', c; end if;
  -- terminal states
  begin update public.certificates set status = 'valid' where id = c.id; raise exception 'FAIL: superseded reopened';
  exception when raise_exception then if sqlerrm like 'FAIL%' then raise; end if; end;
  begin perform public.revoke_certificate(c.id); raise exception 'FAIL: superseded revoked';
  exception when raise_exception then if sqlerrm like 'FAIL%' then raise; end if; end;
  -- a direct UPDATE cannot skip the rules either
  begin update public.certificates set status = 'superseded', superseded_by = c.id where id = (select id from public.certificates where holder_name_en = 'IVAN KOVAL');
        update public.certificates set status = 'valid' where holder_name_en = 'IVAN KOVAL';
        raise exception 'FAIL: superseded -> valid by direct update';
  exception when raise_exception then if sqlerrm like 'FAIL%' then raise; end if; end;
end $$;
reset role;

-- the public sees the chain, without private fields
select public.get_certificate(:'oid')::text as pubold \gset
select set_config('t.pubold', :'pubold', false) \gset
do $$ declare r jsonb := current_setting('t.pubold')::jsonb; begin
  if r->>'status' <> 'superseded' or r->>'superseded_by' is null then raise exception 'FAIL: public view of superseded: %', r; end if;
  if r::text like '%olena@example.com%' then raise exception 'FAIL: email leaked'; end if;
end $$;

-- ---------- mandatory two-factor ----------
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a3', false) \gset
set role authenticated;
do $$ declare a jsonb; begin
  a := public.my_access();
  if a->>'role' <> 'admin' or (a->>'ok')::boolean is not true or (a->>'mfa_required')::boolean then raise exception 'FAIL: my_access %', a; end if;
end $$;
reset role;
update public.app_settings set value = 'true' where key = 'require_mfa';
set role authenticated;
set request.jwt.claims = '{"aal":"aal1"}';
do $$ declare a jsonb; n int; begin
  a := public.my_access();
  if (a->>'ok')::boolean is not false or (a->>'mfa_required')::boolean is not true then raise exception 'FAIL: my_access without MFA %', a; end if;
  select count(*) into n from public.certificates;
  if n <> 0 then raise exception 'FAIL: aal1 session sees % rows while MFA is required', n; end if;
  begin perform public.revoke_certificate('AAAA-AAAA-AAAA'); raise exception 'FAIL: aal1 session revoked';
  exception when insufficient_privilege then null; end;
end $$;
set request.jwt.claims = '{"aal":"aal2"}';
do $$ declare a jsonb; n int; begin
  a := public.my_access();
  if (a->>'ok')::boolean is not true then raise exception 'FAIL: aal2 refused %', a; end if;
  select count(*) into n from public.certificates;
  if n < 5 then raise exception 'FAIL: aal2 session sees % rows', n; end if;
end $$;
reset role;
update public.app_settings set value = 'false' where key = 'require_mfa';

-- settings are invisible to the API
set role authenticated;
do $$ begin
  begin perform 1 from public.app_settings; raise exception 'FAIL: staff can read app_settings';
  exception when insufficient_privilege then null; end;
end $$;
reset role;

select 'ALL ADMIN CHECKS PASSED' as result;
