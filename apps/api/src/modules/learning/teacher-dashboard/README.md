# Teacher dashboard (steps 341–345)

Read-only teacher dashboard: own classes, learner counts, pending
marking, weak topics, upcoming work — every number counted from bound
source-port rows, unbound/failing sections honestly `blocked` with a
null count, small groups (<5) suppressed, child data minimised.
Wired by the Coordinator (`wiring-steps-0341-0365.js`):
assignments/roster/marking/weakTopics/results bound to the real
stores, audit chain bound; upcoming/widgets honestly
blocked/default. Live PostgreSQL migration/RLS not proven. Design:
`docs/architecture/steps-0341-0345-teacher-dashboard-design.md`.
Customers 0, revenue 0, pilot 0.
