# Certificates — Smart People Business School

Генератор двомовних сертифікатів із постійним посиланням для перевірки автентичності.

- Специфікація та модель даних: [docs/SPEC.md](docs/SPEC.md)
- Шаблон сертифіката (макет, тема, рендерер): `src/certificate/`, `src/themes/`
- Тестові приклади з вигаданими іменами: `dev/samples/`
- База даних, правила безпеки й тести: `supabase/`

## Локальний перегляд макета

```
npm run preview      # збирає dev/out/*.html, *.png, *.pdf (потрібні Node 20+ та Playwright для Python)
```

Макет не містить персональних даних. Справжні дані видачі живуть лише в базі даних, не в репозиторії.

## Репозиторій публічний

Тут лише код, макет і документація. **Ніколи не додавайте** персональні дані випускників, списки (CSV/XLSX), резервні копії, паролі чи ключі `service_role`. Реальні дані живуть тільки в базі даних. `.gitignore` блокує типові випадки, але остаточна відповідальність на тому, хто комітить.

## Public verification page

- `site/` — static page (GitHub Pages), `src/` — shared certificate renderer, `assets/fonts` — fonts.
- `bash scripts/assemble-site.sh` builds `_site/`; the workflow `.github/workflows/pages.yml` publishes it.
- Local test with a mocked database: `bash scripts/assemble-site.sh && python3 dev/test-site.py`.
- `site/config.js` holds only the public URL and the **publishable** key. Never put a secret/service_role key anywhere in this repo.

## Admin app

- `site/admin/` — admin (login with optional 2FA, issue one or a CSV batch, search, revoke, replace, audit, backup). Pure logic lives in `src/admin/` (transliteration, period texts, CSV, snapshot builder).
- Tests: `node --test dev/test-admin-units.mjs` (logic), `bash supabase/tests/run.sh` (database), `python3 dev/test-admin.py` and `python3 dev/test-site.py` (browser, mocked database). Run `bash scripts/assemble-site.sh` first.
