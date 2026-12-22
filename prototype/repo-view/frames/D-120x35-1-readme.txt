Home › acme/lantern                                                                      main @ d13402c · fetched 1s ago
 1 Code    2 PRs · open · 7    3 Issues · open · 7
 ─ gh History · 42 ────────────────────────────────────────────────────────────────────────────────────────────────────
 ─ gf Files · main ────────────────────────────────────────────────────────────────────────────────────────────────────
 ┏ README.md ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┓
 ┃Lantern                                                                                                             ┃
 ┃                                                                                                                    ┃
 ┃A small, durable job queue for Bun and SQLite. Lantern keeps every job in one file, runs handlers in the process    ┃
 ┃that enqueued them, and never needs a broker.                                                                       ┃
 ┃                                                                                                                    ┃
 ┃│ Status: used in production by two teams. The storage format is stable since v2.0; the scheduler API may still     ┃
 ┃│ change before v3.                                                                                                 ┃
 ┃                                                                                                                    ┃
 ┃• Install                                                                                                           ┃
 ┃• Quick start                                                                                                       ┃
 ┃• How a job runs                                                                                                    ┃
 ┃• Configuration                                                                                                     ┃
 ┃• Command line                                                                                                      ┃
 ┃• Contributing                                                                                                      ┃
 ┃                                                                                                                    ┃
 ┃Install                                                                                                             ┃
 ┃                                                                                                                    ┃
 ┃  bun add @acme/lantern                                                                                             ┃
 ┃                                                                                                                    ┃
 ┃Lantern needs Bun 1.3 or later. It has no runtime dependencies.                                                     ┃
 ┃                                                                                                                    ┃
 ┃Quick start                                                                                                         ┃
 ┃                                                                                                                    ┃
 ┃Create a queue, register a handler, and enqueue work:                                                               ┃
 ┃                                                                                                                    ┃
 ┃  import { createQueue } from "@acme/lantern";                                                                      ┃
 ┃                                                                                                                    ┃
 ┗━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━ ↓ 105 more lines ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┛
────────────────────── PROTO  D Page and tabs  A Flat tabs  B Code and Items  C Overview  v next ───────────────────────
tab files · gh history · j k scroll · d u page · gg G ends · w wrap · o y link · R reload · / search · ? help · q back
