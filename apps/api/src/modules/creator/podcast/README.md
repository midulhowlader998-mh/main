# Podcast (steps 541–545)

Disjoint submodule under `creator/`; the existing creator module is
read-only and untouched. A creator runs a show of audio episodes; a
listener follows, listens to published episodes and keeps progress.
No live broadcast, no comments, no republishing another creator's
audio.

- Episode state machine: `draft -> processing -> ready -> published`,
  plus `processing_failed` and `withdrawn`. Only `ready` can publish;
  withdrawn episodes leave every public list and cannot be streamed.
- Rights declaration is a hard gate: basis (`own_work` / `licensed`
  with a licence reference / `public_domain`) plus a statement before
  media attach or publish. The statement is owner/content-manager
  material only — never public, never in the audit log.
- File, stream and membership-entitlement ports are **unbound by
  default**: attach answers `FILE_PORT_UNBOUND`, a listening grant
  `STREAM_PORT_UNBOUND`, a members-only episode
  `ENTITLEMENT_PORT_UNBOUND` — all honest 503s, never a fake upload,
  playback address or membership. Bound ports must echo the exact
  episode/listener/media they were asked about.
- No fake listens: there is no listen/play count anywhere; a stream
  grant is not a listen and client progress is not counted as one
  (`listensMeasured: false`). Follower and published counts are real
  row counts.
- Child safety: age band and guardian consent come from the host
  session, never the body. Minors need consent and an age-appropriate
  audience; `adults_only` is never open to a minor; unknown age band
  reads public metadata only. Contact details are rejected in titles,
  descriptions and transcripts.
- Tenant isolation: cross-tenant access answers `NOT_FOUND`, slug
  lookup included. Inputs are allowlisted per operation.
- Routes are a factory, not wired into the shared server; the
  coordinator mounts them. Migration is not applied to any live
  database.

Run own tests: `node --test tests/*.test.js`
