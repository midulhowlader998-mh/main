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

## Auto-push

All code for this project is pushed to this repository with:

```bash
python3 tools/auto_push.py "commit message"
python3 tools/auto_push.py --dry-run   # preview only
```

The script selects tracked and unignored files, refuses secrets and binary
files, and pushes through the connected GitHub connector. A system approval
card may still appear; choose "always allow" for this repository if offered.
