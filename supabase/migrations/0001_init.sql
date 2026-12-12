-- 0001_init.sql — certificates, admin roles, audit log, public verification function.
--
-- Security model (see docs/SPEC.md, section 8):
--   * the public (role "anon") has NO access to any table; it may only call get_certificate(id);
--   * staff (role "authenticated") act through row-level security by role: viewer < issuer < admin;
--   * issued content is immutable: a mistake means revoke + reissue, never edit;
--   * nothing is ever deleted; every change is written to audit_log.
--
-- Run once in the Supabase SQL Editor (Project -> SQL Editor -> New query -> paste -> Run).

-- Safety check: name search relies on the database knowing Cyrillic case mapping (UTF-8 database,
-- which is the Supabase default). Fail early on a database that does not.
do $$ begin
  if lower('ЯҐІЇЄ') <> 'яґіїє' then
    raise exception 'This database cannot lower-case Cyrillic; use a UTF-8 database (e.g. en_US.UTF-8 or C.UTF-8)';
  end if;
end $$;

create extension if not exists pgcrypto with schema extensions;

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------

-- Public certificate ID: 12 symbols from a 31-symbol alphabet (no I, L, O, 0, 1), shown as XXXX-XXXX-XXXX.
-- About 59 bits of randomness; rejection sampling avoids modulo bias.
create or replace function public.gen_cert_id() returns text
language plpgsql volatile set search_path = '' as $$
declare
  alphabet constant text := 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  out text := '';
  b int;
begin
  while length(out) < 12 loop
    b := get_byte(extensions.gen_random_bytes(1), 0);
    if b < 248 then                                   -- 248 = 31 * 8
      out := out || substr(alphabet, (b % 31) + 1, 1);
    end if;
  end loop;
  return substr(out, 1, 4) || '-' || substr(out, 5, 4) || '-' || substr(out, 9, 4);
end $$;

-- Search key for names: lower case, apostrophes (' ’ ʼ) and backticks removed.
create or replace function public.norm_name(t text) returns text
language sql immutable set search_path = '' as $$
  select lower(translate(coalesce(t, ''), '''’ʼ`', ''));
$$;

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------

create table public.admin_users (
  user_id uuid primary key references auth.users (id) on delete cascade,
  role text not null check (role in ('viewer', 'issuer', 'admin')),
  created_at timestamptz not null default now()
);

create or replace function public.has_role(min_role text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.admin_users a
    where a.user_id = auth.uid()
      and array_position(array['viewer', 'issuer', 'admin'], a.role)
          >= array_position(array['viewer', 'issuer', 'admin'], min_role)
  );
$$;

create table public.certificates (
  id text primary key default public.gen_cert_id()
    check (id ~ '^[A-HJKMNP-Z2-9]{4}-[A-HJKMNP-Z2-9]{4}-[A-HJKMNP-Z2-9]{4}$'),
  status text not null default 'valid' check (status in ('valid', 'revoked', 'superseded')),
  issued_on date not null,
  holder_name_uk text not null,
  holder_name_en text not null,
  search_text text generated always as (public.norm_name(holder_name_uk || ' ' || holder_name_en)) stored,
  snapshot jsonb not null,                 -- final texts and design choices frozen at issue time
  template_key text not null,
  template_version int not null,
  email text,                              -- optional, never public
  revoked_at timestamptz,
  revoked_reason text,                     -- internal, never public
  superseded_by text references public.certificates (id),
  created_at timestamptz not null default now(),
  created_by uuid default auth.uid() references auth.users (id),
  constraint revoked_has_date check (status <> 'revoked' or revoked_at is not null),
  constraint superseded_has_ref check (status <> 'superseded' or superseded_by is not null)
);
create index certificates_issued_on_idx on public.certificates (issued_on desc);

create table public.audit_log (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  actor uuid,
  action text not null,
  cert_id text,
  details jsonb
);

-- ---------------------------------------------------------------------------
-- Triggers: immutability of issued content + audit trail
-- ---------------------------------------------------------------------------

create or replace function public.certificates_guard() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.id is distinct from old.id
     or new.snapshot is distinct from old.snapshot
     or new.issued_on is distinct from old.issued_on
     or new.holder_name_uk is distinct from old.holder_name_uk
     or new.holder_name_en is distinct from old.holder_name_en
     or new.template_key is distinct from old.template_key
     or new.template_version is distinct from old.template_version then
    raise exception 'Issued certificate content is immutable: revoke it and issue a new one';
  end if;
  return new;
end $$;

create trigger certificates_guard before update on public.certificates
  for each row execute function public.certificates_guard();

create or replace function public.certificates_audit() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    insert into public.audit_log (actor, action, cert_id, details)
    values (auth.uid(), 'issue', new.id, jsonb_build_object('status', new.status));
  else
    insert into public.audit_log (actor, action, cert_id, details)
    values (auth.uid(), 'update', new.id, jsonb_build_object('from', old.status, 'to', new.status));
  end if;
  return null;
end $$;

create trigger certificates_audit after insert or update on public.certificates
  for each row execute function public.certificates_audit();

-- ---------------------------------------------------------------------------
-- Row-level security: no policy for anon means no access at all
-- ---------------------------------------------------------------------------

alter table public.certificates enable row level security;
alter table public.audit_log enable row level security;
alter table public.admin_users enable row level security;

revoke all on public.certificates, public.audit_log, public.admin_users from anon, authenticated;
grant select, insert, update on public.certificates to authenticated;   -- no delete, ever
grant select on public.audit_log, public.admin_users to authenticated;

create policy certificates_select on public.certificates for select to authenticated
  using (public.has_role('viewer'));
create policy certificates_insert on public.certificates for insert to authenticated
  with check (public.has_role('issuer'));
create policy certificates_update on public.certificates for update to authenticated
  using (public.has_role('admin')) with check (public.has_role('admin'));
create policy audit_select on public.audit_log for select to authenticated
  using (public.has_role('admin'));
create policy admin_self on public.admin_users for select to authenticated
  using (user_id = auth.uid());

-- Helpers are for staff only.
revoke execute on function public.gen_cert_id() from public, anon;
revoke execute on function public.norm_name(text) from public, anon;
revoke execute on function public.has_role(text) from public, anon;
grant execute on function public.gen_cert_id() to authenticated;
grant execute on function public.norm_name(text) to authenticated;
grant execute on function public.has_role(text) to authenticated;

-- ---------------------------------------------------------------------------
-- The ONLY thing the public can do: look up one certificate by its ID.
-- Returns public fields only (never email, internal revoke reason, creator).
-- A revoked certificate is still returned, with its status, so it is never mistaken for a forgery.
-- ---------------------------------------------------------------------------

create or replace function public.get_certificate(p_id text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  cid text := upper(trim(coalesce(p_id, '')));
  r record;
begin
  if cid !~ '^[A-HJKMNP-Z2-9]{4}-[A-HJKMNP-Z2-9]{4}-[A-HJKMNP-Z2-9]{4}$' then
    return null;
  end if;
  select c.id, c.status, c.issued_on, c.revoked_at, c.superseded_by, c.snapshot
    into r from public.certificates c where c.id = cid;
  if not found then
    return null;
  end if;
  return jsonb_build_object(
    'id', r.id,
    'status', r.status,
    'issued_on', r.issued_on,
    'revoked_on', case when r.revoked_at is null then null
                       else (r.revoked_at at time zone 'Europe/Kiev')::date end,
    'superseded_by', r.superseded_by,
    'snapshot', r.snapshot
  );
end $$;

revoke execute on function public.get_certificate(text) from public;
grant execute on function public.get_certificate(text) to anon, authenticated;

-- ---------------------------------------------------------------------------
-- After running this file:
--   1. Authentication -> Users -> Add user (e-mail + password) for each staff member.
--   2. Make the first administrator (replace the e-mail, run once):
--
--        insert into public.admin_users (user_id, role)
--        select id, 'admin' from auth.users where email = 'YOUR-EMAIL@example.com';
-- ---------------------------------------------------------------------------
