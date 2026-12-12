-- Behavioural tests of the security model. Every check raises an exception on failure,
-- and psql stops at the first error (ON_ERROR_STOP).
\set ON_ERROR_STOP on

-- fixtures (as superuser): staff members of each role and one user without a role
insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000000a1', 'viewer@test'),
  ('00000000-0000-0000-0000-0000000000a2', 'issuer@test'),
  ('00000000-0000-0000-0000-0000000000a3', 'admin@test'),
  ('00000000-0000-0000-0000-0000000000a4', 'nobody@test');
insert into public.admin_users (user_id, role) values
  ('00000000-0000-0000-0000-0000000000a1', 'viewer'),
  ('00000000-0000-0000-0000-0000000000a2', 'issuer'),
  ('00000000-0000-0000-0000-0000000000a3', 'admin');

-- ID generator: format and alphabet
do $$
declare i text; n int;
begin
  for n in 1..300 loop
    i := public.gen_cert_id();
    if i !~ '^[A-HJKMNP-Z2-9]{4}-[A-HJKMNP-Z2-9]{4}-[A-HJKMNP-Z2-9]{4}$' then raise exception 'FAIL: bad id %', i; end if;
  end loop;
end $$;

-- name search key unifies apostrophes
do $$ begin
  if public.norm_name('ЛУКʼЯНЕНКО') <> public.norm_name('Лук''яненко')
     or public.norm_name('Лук’яненко') <> public.norm_name('ЛУК''ЯНЕНКО') then
    raise exception 'FAIL: apostrophes are not unified';
  end if;
end $$;

-- an issuer can issue
set role authenticated;
set request.jwt.claim.sub = '00000000-0000-0000-0000-0000000000a2';
insert into public.certificates (issued_on, holder_name_uk, holder_name_en, snapshot, template_key, template_version, email)
values ('2026-12-12', 'ПЕТРО ЛУКʼЯНЕНКО', 'PETRO LUKIANENKO',
        '{"schema":1,"uk":{"name":"ПЕТРО ЛУКʼЯНЕНКО"}}', 'standard', 1, 'secret@example.com');
reset role;

select id as cid from public.certificates limit 1 \gset
select :'cid' as "created certificate";

-- the public (anon): no table access at all, only the lookup function
set role anon;
do $$ begin
  begin perform 1 from public.certificates; raise exception 'FAIL: anon can read certificates';
  exception when insufficient_privilege then null; end;
  begin perform 1 from public.audit_log; raise exception 'FAIL: anon can read audit_log';
  exception when insufficient_privilege then null; end;
  begin perform 1 from public.admin_users; raise exception 'FAIL: anon can read admin_users';
  exception when insufficient_privilege then null; end;
  begin insert into public.certificates (issued_on, holder_name_uk, holder_name_en, snapshot, template_key, template_version)
        values ('2026-01-01', 'X', 'X', '{}', 's', 1); raise exception 'FAIL: anon can insert';
  exception when insufficient_privilege then null; end;
  begin perform public.gen_cert_id(); raise exception 'FAIL: anon can call gen_cert_id';
  exception when insufficient_privilege then null; end;
  if public.get_certificate('AAAA-AAAA-AAAA') is not null then raise exception 'FAIL: unknown id returned data'; end if;
  if public.get_certificate('not an id') is not null then raise exception 'FAIL: garbage returned data'; end if;
  if public.get_certificate(null) is not null then raise exception 'FAIL: null returned data'; end if;
  if public.get_certificate('A'' OR 1=1 --') is not null then raise exception 'FAIL: injection returned data'; end if;
end $$;

-- public lookup works, tolerates case and spaces, and exposes only public fields
select public.get_certificate(lower(' ' || :'cid' || ' '))::text as pub \gset
select set_config('t.pub', :'pub', false) \gset
do $$
declare r jsonb := current_setting('t.pub')::jsonb;
begin
  if r is null then raise exception 'FAIL: lookup returned null'; end if;
  if r ? 'email' or r ? 'revoked_reason' or r ? 'created_by' or r ? 'search_text' then
    raise exception 'FAIL: private field leaked: %', r;
  end if;
  if r::text like '%secret@example.com%' then raise exception 'FAIL: email leaked'; end if;
  if r->>'status' <> 'valid' then raise exception 'FAIL: wrong status'; end if;
  if r->'snapshot'->'uk'->>'name' <> 'ПЕТРО ЛУКʼЯНЕНКО' then raise exception 'FAIL: snapshot not returned intact'; end if;
end $$;
reset role;

-- authenticated but without a staff role: sees nothing, cannot write
set role authenticated;
set request.jwt.claim.sub = '00000000-0000-0000-0000-0000000000a4';
do $$ declare n int; begin
  select count(*) into n from public.certificates;
  if n <> 0 then raise exception 'FAIL: non-staff sees % rows', n; end if;
  begin insert into public.certificates (issued_on, holder_name_uk, holder_name_en, snapshot, template_key, template_version)
        values ('2026-01-01', 'X', 'X', '{}', 's', 1); raise exception 'FAIL: non-staff can insert';
  exception when insufficient_privilege then null; end;
end $$;

-- viewer: can read, cannot issue or revoke
set request.jwt.claim.sub = '00000000-0000-0000-0000-0000000000a1';
do $$ declare n int; begin
  select count(*) into n from public.certificates;
  if n <> 1 then raise exception 'FAIL: viewer sees % rows', n; end if;
  begin insert into public.certificates (issued_on, holder_name_uk, holder_name_en, snapshot, template_key, template_version)
        values ('2026-01-01', 'X', 'X', '{}', 's', 1); raise exception 'FAIL: viewer can insert';
  exception when insufficient_privilege then null; end;
  update public.certificates set status = 'revoked', revoked_at = now();
  get diagnostics n = row_count;
  if n <> 0 then raise exception 'FAIL: viewer revoked % rows', n; end if;
end $$;

-- issuer: cannot revoke
set request.jwt.claim.sub = '00000000-0000-0000-0000-0000000000a2';
do $$ declare n int; begin
  update public.certificates set status = 'revoked', revoked_at = now();
  get diagnostics n = row_count;
  if n <> 0 then raise exception 'FAIL: issuer revoked % rows', n; end if;
end $$;

-- admin: can revoke; cannot edit issued content; cannot delete
set request.jwt.claim.sub = '00000000-0000-0000-0000-0000000000a3';
do $$ declare n int; begin
  update public.certificates set status = 'revoked', revoked_at = now(), revoked_reason = 'internal test reason';
  get diagnostics n = row_count;
  if n <> 1 then raise exception 'FAIL: admin could not revoke'; end if;
  begin update public.certificates set snapshot = '{"tampered":true}'; raise exception 'FAIL: snapshot edited';
  exception when raise_exception then if sqlerrm like 'FAIL%' then raise; end if; end;
  begin update public.certificates set holder_name_en = 'SOMEONE ELSE'; raise exception 'FAIL: name edited';
  exception when raise_exception then if sqlerrm like 'FAIL%' then raise; end if; end;
  begin delete from public.certificates; raise exception 'FAIL: admin deleted a certificate';
  exception when insufficient_privilege then null; end;
end $$;
reset role;

-- a revoked certificate stays publicly visible with its status, and the internal reason stays private
set role anon;
select public.get_certificate(:'cid')::text as pub2 \gset
select set_config('t.pub2', :'pub2', false) \gset
do $$
declare r jsonb := current_setting('t.pub2')::jsonb;
begin
  if r->>'status' <> 'revoked' then raise exception 'FAIL: revoked status not shown'; end if;
  if r->>'revoked_on' is null then raise exception 'FAIL: revoked date missing'; end if;
  if r::text like '%internal test reason%' then raise exception 'FAIL: internal reason leaked'; end if;
end $$;
reset role;

-- the audit trail recorded the issue and the revocation
select (select count(*) from public.audit_log where cert_id = :'cid') = 2 as audit_ok \gset
\if :audit_ok
  select 'audit trail ok' as audit;
\else
  select 1/0;
\endif

select 'ALL SECURITY CHECKS PASSED' as result;
