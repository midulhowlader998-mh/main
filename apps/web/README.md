# @main/web — frontend shell

Zero-dependency BN/EN web shell for MAIN (plain ESM, matching the rest of the
repo; no install step). Bangla is the default locale; exactly one বাংলা|EN
toggle in the header on every route. Light/Dark/কাগজ themes mirror
`packages/design` tokens. Mobile-first: bottom nav + safe-area padding on
small screens, top nav from 900px, 44px+ touch targets.

Routes (hash-based, works on any static host): `#/` landing, `#/dashboard`
dashboard preview, anything else an honest not-found page.

**Honest state:** this shell is not connected to a backend and accounts /
payments are not open. The landing says so, every system card is badged
"being built — not open yet", and every dashboard panel (overview, learning,
wallet, notifications) renders an explicit "তথ্য নেই / No data yet" empty
state. No fake users, balances, counts or testimonials anywhere — the build
fails if fake-claim patterns appear in rendered output, and tests assert the
dashboard contains no invented numbers.

```bash
npm test        # node --test: i18n parity, toggle, empty states, mobile CSS
npm run build   # validate + copy to dist/ (gitignored)
npm start       # static preview server on PORT (default 4173), serves dist/ if built
```

Structure: `src/i18n.js` dictionary (53 keys, bn/en parity enforced),
`src/app.js` pure render functions (unit-tested without a DOM),
`src/main.js` browser wiring (hash routing, persisted locale/theme),
`src/styles.css`, `index.html`, `build.mjs`, `server.mjs`, `tests/`.

Not done yet (needs later waves): backend/API connection, auth screens,
real dashboard data, SEO/prerendering, framework migration if the product
outgrows a static shell.
