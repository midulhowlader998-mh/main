# @main/design

Design tokens (Light/Dark/Paper, bottle-green), super-admin-safe token
overrides (unknown/malformed overrides rejected), CSS variable generation,
WCAG AA contrast math + theme audit, design-QA gate (token parity across
themes, required component states, aria-label for icon-only, 44px touch
targets, breakpoint order), RTL direction + number formatting + dictionary
translation with fallback.

Run: `node --test tests/*.test.js`
