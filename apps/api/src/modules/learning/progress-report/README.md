# Progress report (steps 376–380)

Verifiable progress reports for learner, verified guardian, teacher
(own scope) and institution admin. Every number is counted from
recorded source-port rows (progress, assessment, mistake notebook)
and stored as a frozen snapshot with its source labelled; unbound or
failing sections are honestly `blocked` with null numbers, small
groups (<5) are suppressed, no letter grade is ever invented or
emitted, recipients must each be authorized, and the PDF/file export
port unbound or failing is an honest 503 with no invented link.
Wired by the Coordinator (`wiring-steps-0366-0390.js`, gate
`tenant.resource.read`): sources bind to the real course-catalog /
assessment / mistake-notebook / class stores, guardian links are
verified-only, audit binds to the tenant chain; the file exporter
stays unbound (honest 503).
Live PostgreSQL migration/RLS not proven. Design:
`docs/architecture/steps-0376-0380-progress-report-design.md`.
Customers 0, revenue 0, pilot 0.
