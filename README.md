# MAIN — All-in-One Digital Platform

A completely separate project from UKEEA. Digital-only systems for everyone
aged 18–60, worldwide: learning, work, business, services and community —
in every language and currency, on any device.

## Principles

- Digital only. Nothing physical, nothing that cannot scale globally.
- One core platform; vertical packs on top (education first, then commerce,
  services, creator economy and more).
- Honest state: no fake users, revenue or success messages. Every flow is
  proven end to end before it is called done.
- Mobile first. Bangla and English first, then the world's languages.

## Plan

See [docs/PLAN-50X-ALL-IN-ONE.md](docs/PLAN-50X-ALL-IN-ONE.md).

## Tests & CI

One pinned runtime dependency (`pg` 8.23.1, SEC-33) plus pinned dev-only `typescript`/`@types/node` for the typecheck gate; Node >= 22.18 (`.nvmrc` pins 24), built-in test runner.

```bash
npm ci            # lockfile-exact install (pinned pg driver)
npm test          # whole suite, test-only fast scrypt (tools/test-setup.mjs)
npm run test:full # whole suite at production hashing cost
npm run check:syntax
npm run typecheck # tsc strict over every .ts file (tsconfig.json)
```

CI (`.github/workflows/ci.yml`) shards the suite 4 ways on Node 22 and 24,
re-runs identity/login tests at full production scrypt cost, and
syntax-checks every source file, and typechecks every `.ts` file (`tsc` strict).

## Deployment

Docker (api + web targets), compose, environment variables and
health/readiness probe wiring: [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md)
with [`.env.example`](.env.example) as the config template. Note
`/health/ready` is honestly 503 while persistence is in-memory or
Postgres-partial (DATABASE_URL wires identity+tenant durably; the
rest is snapshot/in-memory until write-through lands).

## Auto-push

All code for this project is pushed to this repository with:

```bash
python3 tools/auto_push.py "commit message"
python3 tools/auto_push.py --dry-run   # preview only
```

The script selects tracked and unignored files, refuses secrets and binary
files, and pushes through the connected GitHub connector. A system approval
card may still appear; choose "always allow" for this repository if offered.
