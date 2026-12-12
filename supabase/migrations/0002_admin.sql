-- 0002_admin.sql — functions for the admin app: issue (single and batch), replace, revoke, reinstate,
-- search, duplicate check, access info; status-transition rules; optional mandatory two-factor login.
--
-- Run once in the Supabase SQL Editor AFTER 0001_init.sql.
--
-- Design notes:
--   * The server (not the browser) generates the public ID and writes the verification link into the
--     snapshot, so a staff member cannot print a link to a foreign domain on a certificate.
--   * Partner logos / signature images may only be inline base64 images: the public page must never be
--     made to load an arbitrary external URL.
--   * Status changes follow fixed rules (valid -> revoked | superseded, revoked -> valid); "superseded" is final.

-- ---------------------------------------------------------------------------
-- Settings (not readable or writable through the API; change them in the SQL Editor)
-- ---------------------------------------------------------------------------

create table public.app_settings (
  key text primary key,
  value text not null
);
alter table public.app_settings enable row level security;
revoke all on public.app_settings from anon, authenticated;

insert into public.app_settings (key, value) values
  ('verify_base', 'https://check.smartpeople.ua/'),   -- the printed verification link = this + ID
  ('require_mfa', 'false');                           -- set to 'true' ONLY after every staff member has enrolled an authenticator app

-- ---------------------------------------------------------------------------
-- Roles, optionally with mandatory two-factor (the session must be "aal2")
-- ---------------------------------------------------------------------------

create or replace function public.has_role(min_role text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.admin_users a
    where a.user_id = auth.uid()
      and array_position(array['viewer', 'issuer', 'admin'], a.role)
          >= array_position(array['viewer', 'issuer', 'admin'], min_role)
  )
  and (
    coalesce((select s.value from public.app_settings s where s.key = 'require_mfa'), 'false') <> 'true'
    or coalesce(auth.jwt() ->> 'aal', '') = 'aal2'
  );
$$;

-- What the admin app needs to know about the current session.
create or replace function public.my_access() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  r text;
  need_mfa boolean := coalesce((select s.value from public.app_settings s where s.key = 'require_mfa'), 'false') = 'true';
  aal text := coalesce(auth.jwt() ->> 'aal', '');
begin
  select a.role into r from public.admin_users a where a.user_id = auth.uid();
  return jsonb_build_object(
    'role', r,
    'aal', aal,
    'mfa_required', need_mfa,
    'ok', r is not null and (not need_mfa or aal = 'aal2')
  );
end $$;

-- ---------------------------------------------------------------------------
-- Status transitions (extends the immutability guard from 0001)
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
  if new.status is distinct from old.status
     and not ((old.status = 'valid' and new.status in ('revoked', 'superseded'))
              or (old.status = 'revoked' and new.status = 'valid')) then
    raise exception 'Status change % -> % is not allowed', old.status, new.status;
  end if;
  if old.superseded_by is not null and new.superseded_by is distinct from old.superseded_by then
    raise exception 'A superseded certificate cannot be changed';
  end if;
  return new;
end $$;

-- ---------------------------------------------------------------------------
-- Internals
-- ---------------------------------------------------------------------------

create or replace function public._program_text(snap jsonb, lang text) returns text
language sql immutable set search_path = '' as $$
  select coalesce(
    case when jsonb_typeof(snap #> array[lang, 'program_lines']) = 'array'
         then (select string_agg(x, ' ') from jsonb_array_elements_text(snap #> array[lang, 'program_lines']) x) end,
    '');
$$;

create or replace function public._issue_one(p_item jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  snap jsonb := p_item -> 'snapshot';
  base text;
  cid text;
  tries int := 0;
  nm_uk text;
  nm_en text;
  iss date;
  img_re constant text := '^data:image/(png|jpeg|webp|svg\+xml);base64,[A-Za-z0-9+/=]+$';
  el jsonb;
  mail text := nullif(btrim(coalesce(p_item ->> 'email', '')), '');
begin
  if jsonb_typeof(snap) is distinct from 'object' then raise exception 'Invalid snapshot'; end if;
  if snap ->> 'schema' is distinct from '1' then raise exception 'Unsupported snapshot schema'; end if;
  if pg_column_size(snap) > 700000 then raise exception 'Snapshot is too large'; end if;

  nm_uk := btrim(coalesce(snap #>> '{uk,name}', ''));
  nm_en := btrim(coalesce(snap #>> '{en,name}', ''));
  if nm_uk = '' or nm_en = '' or length(nm_uk) > 200 or length(nm_en) > 200 then
    raise exception 'Name is required in Ukrainian and English (up to 200 characters)';
  end if;
  if coalesce(snap #>> '{template,key}', '') = '' or coalesce(snap #>> '{template,version}', '') !~ '^[0-9]+$' then
    raise exception 'Template key and version are required';
  end if;
  if jsonb_typeof(snap -> 'signers') is distinct from 'array'
     or jsonb_array_length(snap -> 'signers') not between 1 and 3 then
    raise exception 'One to three signers are required';
  end if;
  if snap ? 'partner_logos' then
    if jsonb_typeof(snap -> 'partner_logos') is distinct from 'array' or jsonb_array_length(snap -> 'partner_logos') > 2 then
      raise exception 'At most two partner logos are allowed';
    end if;
    for el in select * from jsonb_array_elements(snap -> 'partner_logos') loop
      if coalesce(el ->> 'src', '') !~ img_re then raise exception 'Partner logos must be inline base64 images'; end if;
    end loop;
  end if;
  for el in select * from jsonb_array_elements(snap -> 'signers') loop
    if el ? 'signature_src' and coalesce(el ->> 'signature_src', '') !~ img_re then
      raise exception 'Signature images must be inline base64 images';
    end if;
  end loop;
  if mail is not null and (length(mail) > 254 or mail !~ '^[^@\s]+@[^@\s]+$') then
    raise exception 'Invalid e-mail address';
  end if;

  iss := coalesce(nullif(snap ->> 'issued_on', '')::date, (now() at time zone 'Europe/Kiev')::date);
  base := (select s.value from public.app_settings s where s.key = 'verify_base');
  if base is null or base !~ '^https://' then raise exception 'verify_base setting is missing'; end if;

  loop
    cid := public.gen_cert_id();
    exit when not exists (select 1 from public.certificates c where c.id = cid);
    tries := tries + 1;
    if tries > 10 then raise exception 'Could not allocate a unique ID'; end if;
  end loop;

  snap := (snap - 'id' - 'verify_url' - 'status' - 'issued_on')
          || jsonb_build_object('id', cid, 'issued_on', iss, 'status', 'valid', 'verify_url', base || cid);

  insert into public.certificates
    (id, status, issued_on, holder_name_uk, holder_name_en, snapshot, template_key, template_version, email, created_by)
  values
    (cid, 'valid', iss, nm_uk, nm_en, snap, snap #>> '{template,key}', (snap #>> '{template,version}')::int, mail, auth.uid());

  return jsonb_build_object('id', cid, 'verify_url', base || cid);
end $$;
revoke execute on function public._issue_one(jsonb) from public, anon, authenticated;
revoke execute on function public._program_text(jsonb, text) from public, anon;
grant execute on function public._program_text(jsonb, text) to authenticated;   -- pure helper used by the invoker-rights search

-- ---------------------------------------------------------------------------
-- Public-facing (staff only) API
-- ---------------------------------------------------------------------------

-- Issue one or many. p_items: [{"snapshot": {...}, "email": "..."}]; all or nothing.
create or replace function public.issue_certificates(p_items jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  it jsonb;
  out jsonb := '[]'::jsonb;
  i int := 0;
begin
  if not public.has_role('issuer') then raise exception 'Not allowed' using errcode = '42501'; end if;
  if jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items) not between 1 and 500 then
    raise exception 'Send between 1 and 500 certificates at a time';
  end if;
  for it in select * from jsonb_array_elements(p_items) loop
    out := out || (jsonb_build_object('index', i) || public._issue_one(it));
    i := i + 1;
  end loop;
  return out;
end $$;

-- Replace a valid certificate with a corrected one (the old one stays visible as "superseded").
create or replace function public.replace_certificate(p_old text, p_item jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  old_status text;
  res jsonb;
begin
  if not public.has_role('admin') then raise exception 'Not allowed' using errcode = '42501'; end if;
  select c.status into old_status from public.certificates c where c.id = upper(btrim(p_old)) for update;
  if old_status is null then raise exception 'Certificate not found'; end if;
  if old_status <> 'valid' then raise exception 'Only a valid certificate can be replaced'; end if;
  res := public._issue_one(p_item);
  update public.certificates set status = 'superseded', superseded_by = res ->> 'id' where id = upper(btrim(p_old));
  return res;
end $$;

create or replace function public.revoke_certificate(p_id text, p_reason text default null) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not public.has_role('admin') then raise exception 'Not allowed' using errcode = '42501'; end if;
  update public.certificates
     set status = 'revoked', revoked_at = now(), revoked_reason = nullif(btrim(coalesce(p_reason, '')), '')
   where id = upper(btrim(p_id)) and status = 'valid';
  if not found then raise exception 'Only a valid certificate can be revoked'; end if;
end $$;

create or replace function public.reinstate_certificate(p_id text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not public.has_role('admin') then raise exception 'Not allowed' using errcode = '42501'; end if;
  update public.certificates
     set status = 'valid', revoked_at = null, revoked_reason = null
   where id = upper(btrim(p_id)) and status = 'revoked';
  if not found then raise exception 'Only a revoked certificate can be reinstated'; end if;
end $$;

-- Search: by ID, or by words of the name / programme / e-mail (any order, apostrophe-tolerant).
create or replace function public.search_certificates(p_q text default '', p_limit int default 50)
returns table (
  id text, status text, issued_on date, holder_name_uk text, holder_name_en text,
  program_uk text, period_uk text, email text, created_at timestamptz
)
language plpgsql stable security invoker set search_path = '' as $$
declare
  q text := btrim(coalesce(p_q, ''));
  lim int := least(greatest(coalesce(p_limit, 50), 1), 200);
  idq text := upper(regexp_replace(btrim(coalesce(p_q, '')), '[^A-Za-z0-9]', '', 'g'));
  words text[];
begin
  if not public.has_role('viewer') then raise exception 'Not allowed' using errcode = '42501'; end if;

  if idq ~ '^[A-HJKMNP-Z2-9]{12}$' then
    return query
      select c.id, c.status, c.issued_on, c.holder_name_uk, c.holder_name_en,
             public._program_text(c.snapshot, 'uk'), c.snapshot #>> '{uk,period}', c.email, c.created_at
        from public.certificates c
       where c.id = substr(idq, 1, 4) || '-' || substr(idq, 5, 4) || '-' || substr(idq, 9, 4);
    return;
  end if;

  words := array(select w from unnest(string_to_array(public.norm_name(q), ' ')) w where w <> '');
  return query
    select c.id, c.status, c.issued_on, c.holder_name_uk, c.holder_name_en,
           public._program_text(c.snapshot, 'uk'), c.snapshot #>> '{uk,period}', c.email, c.created_at
      from public.certificates c
     where not exists (
       select 1 from unnest(words) w
        where (c.search_text || ' ' || public.norm_name(coalesce(c.email, '')) || ' '
               || public.norm_name(public._program_text(c.snapshot, 'uk')) || ' '
               || public.norm_name(public._program_text(c.snapshot, 'en')))
              not like '%' || replace(replace(replace(w, '\', '\\'), '%', '\%'), '_', '\_') || '%' escape '\'
     )
     order by c.issued_on desc, c.created_at desc
     limit lim;
end $$;

-- Already issued (valid) certificates for the same person, programme and period.
-- p_items: [{"name_uk": "...", "program_uk": "...", "period_uk": "..."}]  ->  [{"index": n, "id": "...", "issued_on": "..."}]
create or replace function public.find_duplicates(p_items jsonb) returns jsonb
language plpgsql stable security invoker set search_path = '' as $$
begin
  if not public.has_role('viewer') then raise exception 'Not allowed' using errcode = '42501'; end if;
  if jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items) > 500 then
    raise exception 'Send up to 500 items';
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object('index', t.ord - 1, 'id', c.id, 'issued_on', c.issued_on))
      from jsonb_array_elements(p_items) with ordinality as t(item, ord)
      join public.certificates c
        on c.status = 'valid'
       and public.norm_name(c.holder_name_uk) = public.norm_name(t.item ->> 'name_uk')
       and public._program_text(c.snapshot, 'uk') = coalesce(t.item ->> 'program_uk', '')
       and coalesce(c.snapshot #>> '{uk,period}', '') = coalesce(t.item ->> 'period_uk', '')
  ), '[]'::jsonb);
end $$;

-- Execution rights: staff only (each function also checks the role itself).
revoke execute on function
  public.my_access(), public.issue_certificates(jsonb), public.replace_certificate(text, jsonb),
  public.revoke_certificate(text, text), public.reinstate_certificate(text),
  public.search_certificates(text, int), public.find_duplicates(jsonb)
  from public, anon;
grant execute on function
  public.my_access(), public.issue_certificates(jsonb), public.replace_certificate(text, jsonb),
  public.revoke_certificate(text, text), public.reinstate_certificate(text),
  public.search_certificates(text, int), public.find_duplicates(jsonb)
  to authenticated;

-- ---------------------------------------------------------------------------
-- Two-factor login (optional, recommended)
--   1. In the admin app open "Акаунт" and add an authenticator app (Google Authenticator, Microsoft Authenticator, ...).
--   2. When EVERY staff member has done so, make it mandatory (run once in the SQL Editor):
--        update public.app_settings set value = 'true' where key = 'require_mfa';
--      If someone is locked out, an administrator can switch it back:
--        update public.app_settings set value = 'false' where key = 'require_mfa';
-- ---------------------------------------------------------------------------
