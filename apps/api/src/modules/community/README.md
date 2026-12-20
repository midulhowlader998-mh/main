# Community module

Groups and channels, posts, comments (one reply level), reactions, Q&A with
accepted answers and votes, reputation computed from evidence, reports,
moderation actions (dismiss / remove / warn / suspend / group-ban), appeals,
blocks, rate limiting, and an append-only audit trail.

Note: a Bangladeshi social-feed addition (short posts, follow, share) was
requested and then cancelled by the owner on 2026-12-20 — it is deliberately
not built here. This module is group/community space, not a personal feed.

## Rules enforced in code

- Join policies: open, approval (pending until a group admin decides),
  invite-only (invites have use limits, expiry, revocation).
- Private groups do not leak existence: non-members get NOT_FOUND, and they
  never appear in public discovery.
- Channels: only owner/admins post; members comment/react if enabled.
  Q&A lives in groups, not channels.
- Roles: owner > admin > member. Only the owner promotes/demotes admins,
  removes/bans admins, transfers ownership, or archives. The owner must
  transfer ownership before leaving.
- Content is soft-deleted (tombstone, body blanked); edits are author-only
  inside a 15-minute window; pinned posts are capped (default 3).
- One reaction and one vote per user per target (toggle/replace semantics);
  no self-votes; only the asker accepts an answer, never their own.
- Reputation is computed live (accepted +15, upvote +10, downvote −2) —
  there is no stored balance to buy or grant.
- Moderation: every sanction needs a written reason and lands in the audit
  trail. A report alone is not proof; duplicate open reports from the same
  reporter are idempotent. Community-wide suspension is platform-only.
- Appeals: only the sanctioned user, once per action, decided by a
  **different** moderator than the one who acted. Overturning restores
  removed content (snapshot kept at removal time), lifts suspension, or
  unbans.
- Blocks stop comments/reactions/answers on the blocker's content.
- Rate limits per user+action (post/comment/question/answer/report).

## Integration

Framework-agnostic. `CommunityService` is the domain facade;
`communityRoutes()` returns a route table under `/api/v1/community/...`
with a declared permission per route. The integrator supplies `actorId` +
`roles` from identity/RBAC (`platform_moderator`/`platform_admin` for
platform moderation) — never from the request body. Group moderation is
checked against group-admin membership inside the domain.
`dispatchCommunity()` matches and runs a route without a framework,
returning `{status, body}` with bilingual (EN/BN) errors.

Storage is a port (`CommunityStore`); `createMemoryStore()` is the reference
implementation. Schema: `migrations/0001_community.sql` (17 tables
mirroring the store maps). A SQL adapter must keep unique
membership/reaction/vote keys, soft deletes, and the append-only audit;
until it exists, a restart loses all community data.

Config (`CommunityConfig`): `maxPinnedPosts` (3), `editWindowMs` (15 min),
`rateLimits`. Clock and ID generation are injectable for tests.

## Tests

```bash
node --test "apps/api/src/modules/community/tests/*.test.ts"
```

TypeScript uses erasable syntax only and explicit `.ts` import extensions,
so Node ≥ 22.6 runs it directly; bundlers/tsx handle the same imports.

## PostgreSQL adapter (Wave 16)

`postgres-store.ts` (`PostgresCommunityStore`) persists every store
collection over the packages/db port (migration 0001): record upserts,
conditional invite consumption, one-open-report dedupe, ownership
transfer in one transaction, latest-wins suspensions, append-only audit,
and `hydrate()` back into a `CommunityStore`. Platform-level module, no
tenant RLS — service connection only. It is the durable layer beside the
synchronous service, not yet wired into the live path (host/coordinator
work), and is tested against a recording fake pool
(`tests/postgres-store.test.ts`, 9 tests), NOT a live PostgreSQL.
