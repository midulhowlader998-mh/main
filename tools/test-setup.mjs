// Test-runner setup, loaded via `node --import ./tools/test-setup.mjs --test ...`
// (see the root "test" script). It runs in the runner's main process before
// any test file is spawned, so the env set here is inherited by every test
// child process.
//
// Why: password hashing uses OWASP-strength scrypt (N=32768, r=8, p=3) in
// production. Hundreds of tests register/log in users, so at full cost the
// suite spends most of its wall-clock inside scrypt (measured 2026-12-20:
// full suite still unfinished after 271s on a shared 1.5-CPU VM). The flag
// below lets identity/secrets.ts use cheap parameters *only* when
// NODE_ENV=test AND this explicit opt-in are both present; production
// ignores it entirely. `npm run test:full` runs without this file, at real
// production cost, and CI re-runs the identity/login tests that way.
process.env.NODE_ENV = "test";
process.env.MAIN_TEST_FAST_HASH = "1";
