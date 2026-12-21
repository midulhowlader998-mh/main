# Bilingual bn/en (steps 366-370)

Bangla and English as equal first-class locales, with exactly one
বাংলা|EN control per screen/role and no half translations.

- `catalog.js` — core entries (bn+en together, human-reviewed),
  value/entry validation: Bangla-script integrity for bn, no Bangla
  script smuggled into en, mixed-language rejection, plain text only
  (no markup), no bidi controls, placeholder parity, and machine
  output can never be claimed reviewed without a named reviewer.
- `service.js` — TranslationCatalog + LocaleResolver. Missing
  translation: the other locale's real text with `localeFallback`
  and a bilingual notice, never the key name, never blank. Machine
  text: always `machine_unreviewed` with a notice. User content is
  never auto-translated. Tenant overrides are visible only to that
  tenant. Locale preference is per (tenant, account), session actor
  only; resolution order explicit > saved > Accept-Language > bn.
  Number/currency formatting follows the locale (bn digits in bn).
- `routes.js` — wired by the Coordinator
  (`wiring-steps-0366-0390.js`, gate `authenticated`):
  `GET /api/v1/i18n/catalog/:locale`, `PUT /api/v1/users/me/locale`.
  No catalog write route. Body account/tenant/role fields are
  ignored; the gap count shows only to platform_admin
  (platform.system.configure grant).
- `screen.js` — the single toggle model (header/settings are the
  same one control), `assertSingleToggle` host guard, settings
  screen, fallback/machine notice rendering, mobile wrap/cap,
  44px touch target, selected state by text + aria-pressed.
- `migrations/0001_bilingual.sql` (+ down) — `translation_keys`,
  `translation_values`, `user_locale_preferences` with script,
  provenance and plain-text CHECKs and forced RLS. Not yet run
  against live PostgreSQL in this workspace.

Preference persistence: the service takes a store interface; the
default in-memory store is process-lifetime only
(`preferenceDurable: false`). Durable persistence needs the host to
bind `user_locale_preferences` — blocked until a durable store
is bound + live PostgreSQL proof. Customers 0, revenue 0, pilot 0.
