-- TEST DATA ONLY (fictional person). Run once in Supabase -> SQL Editor to try the public page.
-- After the test you may keep these rows (harmless) or remove them in the SQL Editor:
--   delete from public.certificates where id in ('M6VP-3ZRD-9HCN', 'R3HW-5NFC-8VJE');
-- (the SQL Editor runs with the owner role; the app itself can never delete certificates)

insert into public.certificates
  (id, status, issued_on, holder_name_uk, holder_name_en, snapshot, template_key, template_version)
values
  ('M6VP-3ZRD-9HCN', 'valid', '2026-05-29', 'ГЕННАДІЙ ІВАНЕНКО', 'HENNADII IVANENKO',
   $json${
  "schema": 1,
  "id": "M6VP-3ZRD-9HCN",
  "issued_on": "2026-05-29",
  "status": "valid",
  "verify_url": "https://check.smartpeople.ua/M6VP-3ZRD-9HCN",
  "template": {
    "key": "standard",
    "version": 1,
    "theme": "smartpeople"
  },
  "partner_logos": [],
  "uk": {
    "intro": "Цей сертифікат засвідчує, що",
    "name": "ГЕННАДІЙ ІВАНЕНКО",
    "action_lines": [
      "завершив корпоративний онлайн-курс",
      "для команди Банку Зразок"
    ],
    "program_lines": [
      "“Інструменти штучного інтелекту для бізнесу”"
    ],
    "period": "ТРАВЕНЬ 2026"
  },
  "en": {
    "intro": "This is to certify that",
    "name": "HENNADII IVANENKO",
    "action_lines": [
      "has completed corporate online course for",
      "Bank Zrazok team"
    ],
    "program_lines": [
      "\"Artificial Intelligence Tools for Business\""
    ],
    "period": "MAY 2026"
  },
  "signers": [
    {
      "name_en": "Olena Shevchenko",
      "title_en": "CEO Smart People Business School",
      "display": "en"
    },
    {
      "name_en": "Oleksandr (Alex) Sample",
      "title_en": "AI Technology Development Manager, Example Digital",
      "display": "en"
    }
  ]
}$json$::jsonb, 'standard', 1);

-- a revoked example, to see the red banner
insert into public.certificates
  (id, status, issued_on, holder_name_uk, holder_name_en, snapshot, template_key, template_version, revoked_at, revoked_reason)
values
  ('R3HW-5NFC-8VJE', 'revoked', '2026-05-29', 'ГЕННАДІЙ ІВАНЕНКО', 'HENNADII IVANENKO',
   $json${
  "schema": 1,
  "id": "R3HW-5NFC-8VJE",
  "issued_on": "2026-05-29",
  "status": "revoked",
  "verify_url": "https://check.smartpeople.ua/R3HW-5NFC-8VJE",
  "template": {
    "key": "standard",
    "version": 1,
    "theme": "smartpeople"
  },
  "partner_logos": [],
  "uk": {
    "intro": "Цей сертифікат засвідчує, що",
    "name": "ГЕННАДІЙ ІВАНЕНКО",
    "action_lines": [
      "завершив корпоративний онлайн-курс",
      "для команди Банку Зразок"
    ],
    "program_lines": [
      "“Інструменти штучного інтелекту для бізнесу”"
    ],
    "period": "ТРАВЕНЬ 2026"
  },
  "en": {
    "intro": "This is to certify that",
    "name": "HENNADII IVANENKO",
    "action_lines": [
      "has completed corporate online course for",
      "Bank Zrazok team"
    ],
    "program_lines": [
      "\"Artificial Intelligence Tools for Business\""
    ],
    "period": "MAY 2026"
  },
  "signers": [
    {
      "name_en": "Olena Shevchenko",
      "title_en": "CEO Smart People Business School",
      "display": "en"
    },
    {
      "name_en": "Oleksandr (Alex) Sample",
      "title_en": "AI Technology Development Manager, Example Digital",
      "display": "en"
    }
  ]
}$json$::jsonb, 'standard', 1, '2026-12-01 10:00+00', 'test');
