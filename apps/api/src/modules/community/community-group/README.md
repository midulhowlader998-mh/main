# Community group (steps 481-485)

Member-chosen groups for discussion, announcements and shared resources.
There is no short-post social feed here (cancelled by the owner), no
follow graph and no pushing strangers' posts: a member picks a group
and enters it.

- Join policies: open, approval, invite-only (hashed codes, use limits,
  expiry, revocation). Private groups hide their existence from
  non-members and never appear in discovery.
- Roles: owner, moderator, member, read-only. Announcements are
  owner/moderator only; pinned posts are capped.
- Public community is verified-adult only: identity supplies
  `adultVerified` in ctx, never the request body. Supervised institution
  spaces for younger learners are a separate surface, not public groups.
- No contact details in posts; child-safety reports hide the post at
  once pending moderator review. Every moderator action needs a written
  reason and lands in the append-only audit log; ban appeals are decided
  by a different moderator than the one who banned.
- Member counts are computed from active memberships. Supplied counts,
  roles or owner ids are rejected. Member lists expose display name and
  role only; contact details are never stored here.
- Tenant isolation on every read/write; another tenant gets NOT_FOUND.
  Schema: `migrations/0001_community_group.sql` (cg_* tables, RLS).
- Owner must transfer before leaving; on owner account closure the
  longest-serving moderator inherits, otherwise the group archives
  read-only. Rule changes bump a version and notify active members.
  Course-linked groups state the rule up front: enrolment end turns the
  member read-only with a notification.
- Notifications go to active members only and are deduped while unread.

Storage is in-memory in this layer; the migration is the durable schema
and a SQL adapter is coordinator wiring. Routes are a factory under
`/api/v1/community/groups...`, not yet wired into the shared server.

Tests: `node --test "tests/*.test.js"` from this folder.
