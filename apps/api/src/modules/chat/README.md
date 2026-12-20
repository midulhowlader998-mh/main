# Chat module — institution/community chat

Digital-only, plain JavaScript (ESM), no dependencies. Tests: `node --test tests/*.test.js` (20 tests).

This is **not a public social feed** and has **no stranger contact**:
there is no timeline, follow/discover, anonymous or guest messaging, and
no way to message someone outside your tenant (institution/community).

## Boundaries (enforced in `service.js`)

- **Actor** = `{ tenantId, userId, role? }` from the host's authenticated
  session — never from a request body. Membership facts come from the
  injected **directory** (`directory.js`), populated server-side by the
  host from identity/tenant/community modules. Chat never trusts
  client-supplied membership.
- **1:1 direct chat**: both users must be members of the same tenant
  **and** share at least one community group (class/cohort/club).
  The host may explicitly relax this to tenant-only directory policy
  with `directRequiresSharedGroup: false` — cross-tenant is refused
  either way. Opening the same pair twice returns the existing
  conversation (`created: false`).
- **Group chat**: created from tenant members only (cap
  `maxGroupMembers`, default 500); owner/admin/member roles, add/remove,
  leave (owner transfers first), rename, archive (read-only), mute.
  Late joiners do not see history from before they joined.
- Non-participants and cross-tenant actors get `CONVERSATION_NOT_FOUND`
  — existence is not leaked across the boundary.

## Messages

- Text only, 1–4000 chars (`maxBodyLength`), optional `replyToId`
  (visible message in the same conversation), per-conversation monotonic
  `seq`, cursor pagination (`beforeSeq`, limit ≤ 100).
- **Idempotent send** on `clientMessageId` (per sender + conversation):
  a retry returns the original; reuse with a different body is
  `IDEMPOTENCY_CONFLICT`, never a silent second message.
- **Edit**: author only, within `editWindowMs` (default 15 min);
  edit history is retained for moderators only, never shown to
  participants. Editing into a held term moves the message into hold.
- **Delete**: author or moderator; soft-delete tombstone — participants
  see `body: null`, reactions are cleared. The original body is
  retained server-side for report investigation/audit; the host owns
  the retention/erasure policy.
- **Reactions**: toggle, allowlist (`allowedReactions`), visible
  messages only.
- **Read receipts**: recorded only when a participant actually calls
  `markRead` (monotonic, per-message receipt rows). Nothing here claims
  device delivery — see gaps.

## Moderation hold, block, report

- Message statuses: `visible | held | rejected | deleted`. A message is
  **held** (invisible to everyone except author + moderators, no unread
  count, no preview) when it matches a host-configured held term, the
  sender is under a moderator **sender hold**, a moderator holds it
  manually, or it reaches `reportAutoHoldThreshold` (default 3) distinct
  open reporters. The author sees `holdReason: "under_review"` — the
  exact trigger is moderator-only. Moderators `approveMessage` /
  `rejectMessage` from `listHeld`.
- Screening is a plain term list only — **not** an AI classifier, and it
  will miss obfuscation. Do not present it as more than it is.
- **Block**: stops direct chat both ways (open + send), hides the blocked
  author's group messages for the blocker only (class groups keep
  working for everyone else). Unblock restores direct chat.
- **Report**: visible messages only, reason enum, duplicate open reports
  from the same reporter dedupe; moderators resolve/dismiss from
  `listReports`.
- Moderator = tenant member with role `moderator`/`admin`, or platform
  `ops` (cross-tenant). Every moderation action and every
  non-participant moderator read is written to the audit log
  (`listAudit`).

## Rate limits & kill-switch

- Sliding-window limits per tenant+user+action (`rate-limit.js`):
  send 30/min, edit 30/min, reaction 60/min, createConversation 20/hr,
  addMember 60/hr, report 10/hr, block 30/hr — all configurable.
  `RATE_LIMITED` carries `retryAfterMs`.
- Kill-switch flags: `module, directMessages, groups, sending,
  reactions, reports`. Disabling requires an actor + reason and is
  recorded in history. While disabled, mutations fail with
  `MODULE_DISABLED` (503); reads/history/receipts stay available.
  Nothing silently succeeds.

## Files

| File | Purpose |
|---|---|
| `service.js` | `ChatService` — all rules above |
| `directory.js` | `MembershipDirectory` (host-populated; injectable) |
| `store.js` | `MemoryStore` reference store |
| `rate-limit.js` | sliding-window `RateLimiter` |
| `kill-switch.js` | feature flags |
| `errors.js` | `ChatError` with `code` (+ `statusCode` where relevant) |
| `migrations/0001_chat.sql` / `0001_chat.down.sql` | PostgreSQL schema, RLS tenant isolation |
| `tests/chat.test.js` | 20 `node --test` tests |

## Honest gaps — not built, not faked

- **No realtime transport**: no WebSocket push, presence, typing
  indicators, voice notes or calls. The host layer delivers "new
  message" signals; until it exists, clients poll `listMessages` /
  `listConversations`. No "delivered" state is claimed anywhere.
- **No attachments/media**: text only. File upload needs a real storage
  provider and scanning policy first.
- **In-memory reference store + rate limiter**: single instance only,
  data does not survive restart, rate limits are not shared across
  instances. Production needs the PostgreSQL schema in `migrations/`
  (plus a shared rate-limit store); the SQL has **not** been executed
  against a live PostgreSQL in this environment.
- **No end-to-end encryption**; moderators can read tenant chat for
  investigation (audited). Do not market this as private from the
  institution.
- **No HTTP routes**: the host mounts `ChatService` behind its own
  auth/session layer and maps `ChatError.code` to responses.

## PostgreSQL adapter (Wave 16)

`postgres-store.js` (`PostgresChatStore`) persists conversations,
participants, messages, reactions, receipts, blocks, reports, sender
holds, audit and kill switches over the packages/db port (migrations
0001+0002, FORCE RLS via `withTenant`): direct-chat and client-message
idempotency return the original row, seq collisions map to
`SEQ_CONFLICT`, and `hydrate(tenantId)` loads a `MemoryStore`. It is the
durable layer beside the synchronous service, not yet wired into the
live path (host/coordinator work), and is tested against a recording
fake pool (`tests/postgres-store.test.js`, 8 tests), NOT a live
PostgreSQL.
