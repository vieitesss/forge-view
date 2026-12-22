Home › acme/lantern                                                                                                                        main @ d13402c · fetched 2s ago
┏ README.md ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━ ↑ 96 more lines ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┓ ┌ gf Files ─────────────────────────────────────────────────────┐
┃               │                        │               │ another process added                       ┃ │▸ .github/                                                     │
┃drainTimeout   │ LANTERN_DRAIN_TIMEOUT  │ 10000         │ how long stop() waits before it aborts      ┃ │▸ bench/                                                       │
┃retention.done │ LANTERN_RETENTION_DONE │ 1d            │ how long finished jobs stay                 ┃ │▸ docs/                                                        │
┃                                                                                                      ┃ │▸ examples/                                                    │
┃Command line                                                                                          ┃ │▸ src/                                                         │
┃                                                                                                      ┃ └─────────────────────── ↓ 8 more lines ────────────────────────┘
┃  $ lantern ls --queue email.send                                                                     ┃ ┌ gh History · 42 ──────────────────────────────────────────────┐
┃  ID        STATE   LANE           ATTEMPT  RUN AT                                                    ┃ │   fix(scheduler): give a lease back when its worker … 23m ago│
┃  01JF3K9P  leased  account:1841   1/8      now (pid 4127)                                            ┃ │   feat(cli): list a dead job's last error in `lantern… 1h ago│
┃  01JF3KA2  ready   account:1841   0/8      now                                                       ┃ │   docs: say when a lane blocks                         3h ago│
┃  01JF3KB7  dead    account:77     8/8      2h ago   SMTP 550: mailbox unavailable                    ┃ │   perf(storage): lease with one statement instead of … 7h ago│
┃                                                                                                      ┃ │   test: cover two workers racing for one lane         13h ago│
┃  $ lantern replay 01JF3KB7                                                                           ┃ │   refactor(scheduler): move the wake timer into wake… 21h ago│
┃  replayed 1 job                                                                                      ┃ │   chore(deps): bump typescript from 5.9.2 to 5.9.3 (#… 1d ago│
┃                                                                                                      ┃ │   fix(cli): keep the table aligned with a wide lane n… 1d ago│
┃• lantern ls lists jobs.                                                                              ┃ │   feat: snooze a job without spending an attempt (#20… 2d ago│
┃• lantern replay <id> makes a dead job ready again, with its attempts reset.                          ┃ │   feat(telemetry): export spans over OTLP, a batch at… 2d ago│
┃• lantern purge --state dead --older-than 30d deletes them.                                           ┃ │   fix(storage): sweep done jobs in chunks so a large … 3d ago│
┃• lantern doctor checks the file's integrity, its WAL size and its leases.                            ┃ └─────────────────────── ↓ 31 more lines ───────────────────────┘
┃                                                                                                      ┃ ┌ 1 PRs · open · 7 ─────────────────────────────────────────────┐
┃Observability                                                                                         ┃ │   #219 feat(scheduler): wake a sleeping worker throug…    │
┃                                                                                                      ┃ │   #218 Show a dead job's last error in `lantern ls --…    │
┃Lantern emits one event for each state change. Subscribe to forward them:                             ┃ │   #216 refactor(storage): one prepared statement for …    │
┃                                                                                                      ┃ │   #215 chore(deps): bump actions/checkout from 5 to 6      │
┃  queue.on("settled", ({ job, outcome, durationMs }) => {                                             ┃ │   #210 Cron schedules: enqueue a job on a calendar ru…       │
┃    metrics.histogram("lantern.duration", durationMs, { queue: job.name, outcome });                  ┃ │   #205 docs: a page for operators                         │
┃  });                                                                                                 ┃ │   #198 Batch enqueue in one transaction                    │
┃                                                                                                      ┃ │                                                               │
┃Contributing                                                                                          ┃ │                                                               │
┃                                                                                                      ┃ └───────────────────────────────────────────────────────────────┘
┃Run bun install, then bun run check. Read docs/architecture.md before you touch the scheduler: its    ┃ ┌ 2 Issues · open · 7 ──────────────────────────────────────────┐
┃lease rules are easy to break and hard to test by hand.                                               ┃ │   #217 A lane with a dead job never says it is blocked       │
┃                                                                                                      ┃ │   #212 `lantern ls` hides why a job died                     │
┃1. Open an issue first for anything larger than a bug fix.                                            ┃ │   #207 A stopped worker keeps its lease for 30 seconds       │
┃2. Keep one change in each pull request.                                                              ┃ │   #203 Purge by queue name                                   │
┃3. Add a line to CHANGELOG.md for anything a user can see.                                            ┃ │   #195 Windows: the WAL file stays locked after stop()       │
┃                                                                                                      ┃ │   #188 Cron schedules                                        │
┃License                                                                                               ┃ │   #171 Document what a heartbeat costs                       │
┃                                                                                                      ┃ │                                                               │
┃MIT © Acme                                                                                            ┃ │                                                               │
┗━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┛ └───────────────────────────────────────────────────────────────┘
────────────────────────────────────────────────── PROTOTYPE  A Flat tabs  B Code and Items  C Overview  v next layout ───────────────────────────────────────────────────
tab sidebar · 1/2 PRs/Issues · gf files · gh history · j k scroll · d u page · gg G ends · w wrap · o y link · R reload · / search · ? help · q back
