Home › acme/lantern                                                                      main @ d13402c · fetched 1s ago
┏ README.md ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┓ ┌ gf Files ──────────────────────────────────┐
┃Lantern                                                                ┃ │▸ .github/                                  │
┃                                                                       ┃ │▸ bench/                                    │
┃A small, durable job queue for Bun and SQLite. Lantern keeps every job ┃ │▸ docs/                                     │
┃in one file, runs handlers in the process that enqueued them, and never┃ └───────────── ↓ 10 more lines ──────────────┘
┃needs a broker.                                                        ┃ ┌ gh History · 42 ───────────────────────────┐
┃                                                                       ┃ │   fix(scheduler): give a lease ba… 23m ago│
┃│ Status: used in production by two teams. The storage format is stable┃ │   feat(cli): list a dead job's las… 1h ago│
┃│ since v2.0; the scheduler API may still change before v3.            ┃ │   docs: say when a lane blocks      3h ago│
┃                                                                       ┃ │   perf(storage): lease with one st… 7h ago│
┃• Install                                                              ┃ │   test: cover two workers racing … 13h ago│
┃• Quick start                                                          ┃ │   refactor(scheduler): move the w… 21h ago│
┃• How a job runs                                                       ┃ │   chore(deps): bump typescript fro… 1d ago│
┃• Configuration                                                        ┃ │   fix(cli): keep the table aligned… 1d ago│
┃• Command line                                                         ┃ └───────────── ↓ 34 more lines ──────────────┘
┃• Contributing                                                         ┃ ┌ 1 PRs · open · 7 ──────────────────────────┐
┃                                                                       ┃ │   #219 feat(scheduler): wake a sle…    │
┃Install                                                                ┃ │   #218 Show a dead job's last erro…    │
┃                                                                       ┃ │   #216 refactor(storage): one prep…    │
┃  bun add @acme/lantern                                                ┃ │   #215 chore(deps): bump actions/c…     │
┃                                                                       ┃ │   #210 Cron schedules: enqueue a j…       │
┃Lantern needs Bun 1.3 or later. It has no runtime dependencies.        ┃ │   #205 docs: a page for operators      │
┃                                                                       ┃ └────────────── ↓ 1 more line ───────────────┘
┃Quick start                                                            ┃ ┌ 2 Issues · open · 7 ───────────────────────┐
┃                                                                       ┃ │   #217 A lane with a dead job never says …│
┃Create a queue, register a handler, and enqueue work:                  ┃ │   #212 `lantern ls` hides why a job died  │
┃                                                                       ┃ │   #207 A stopped worker keeps its lease f…│
┃  import { createQueue } from "@acme/lantern";                         ┃ │   #203 Purge by queue name                │
┃                                                                       ┃ │   #195 Windows: the WAL file stays locked…│
┃  const queue = createQueue({ path: "./jobs.db", concurrency: 4 });    ┃ │   #188 Cron schedules                     │
┃                                                                       ┃ │   #171 Document what a heartbeat costs    │
┗━━━━━━━━━━━━━━━━━━━━━━━━━━ ↓ 137 more lines ━━━━━━━━━━━━━━━━━━━━━━━━━━━┛ └────────────────────────────────────────────┘
────────────────────── PROTO  D Page and tabs  A Flat tabs  B Code and Items  C Overview  v next ───────────────────────
tab sidebar · 1/2 PRs/Issues · gf files · gh history · j k scroll · o y link · R reload · / search · ? help · q back
