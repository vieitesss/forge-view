Home › acme/lantern                                                                                                                        main @ d13402c · fetched 1s ago
┏ README.md ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┓ ┌ gf Files ─────────────────────────────────────────────────────┐
┃Lantern                                                                                               ┃ │▸ .github/                                                     │
┃                                                                                                      ┃ │▸ bench/                                                       │
┃A small, durable job queue for Bun and SQLite. Lantern keeps every job in one file, runs handlers in  ┃ │▸ docs/                                                        │
┃the process that enqueued them, and never needs a broker.                                             ┃ │▸ examples/                                                    │
┃                                                                                                      ┃ │▸ src/                                                         │
┃│ Status: used in production by two teams. The storage format is stable since v2.0; the scheduler API ┃ └─────────────────────── ↓ 8 more lines ────────────────────────┘
┃│ may still change before v3.                                                                         ┃ ┌ gh History · 42 ──────────────────────────────────────────────┐
┃                                                                                                      ┃ │   fix(scheduler): give a lease back when its worker … 23m ago│
┃• Install                                                                                             ┃ │   feat(cli): list a dead job's last error in `lantern… 1h ago│
┃• Quick start                                                                                         ┃ │   docs: say when a lane blocks                         3h ago│
┃• How a job runs                                                                                      ┃ │   perf(storage): lease with one statement instead of … 7h ago│
┃• Configuration                                                                                       ┃ │   test: cover two workers racing for one lane         13h ago│
┃• Command line                                                                                        ┃ │   refactor(scheduler): move the wake timer into wake… 21h ago│
┃• Contributing                                                                                        ┃ │   chore(deps): bump typescript from 5.9.2 to 5.9.3 (#… 1d ago│
┃                                                                                                      ┃ │   fix(cli): keep the table aligned with a wide lane n… 1d ago│
┃Install                                                                                               ┃ │   feat: snooze a job without spending an attempt (#20… 2d ago│
┃                                                                                                      ┃ │   feat(telemetry): export spans over OTLP, a batch at… 2d ago│
┃  bun add @acme/lantern                                                                               ┃ │   fix(storage): sweep done jobs in chunks so a large … 3d ago│
┃                                                                                                      ┃ └─────────────────────── ↓ 31 more lines ───────────────────────┘
┃Lantern needs Bun 1.3 or later. It has no runtime dependencies.                                       ┃ ┌ 1 PRs · open · 7 ─────────────────────────────────────────────┐
┃                                                                                                      ┃ │   #219 feat(scheduler): wake a sleeping worker throug…    │
┃Quick start                                                                                           ┃ │   #218 Show a dead job's last error in `lantern ls --…    │
┃                                                                                                      ┃ │   #216 refactor(storage): one prepared statement for …    │
┃Create a queue, register a handler, and enqueue work:                                                 ┃ │   #215 chore(deps): bump actions/checkout from 5 to 6      │
┃                                                                                                      ┃ │   #210 Cron schedules: enqueue a job on a calendar ru…       │
┃  import { createQueue } from "@acme/lantern";                                                        ┃ │   #205 docs: a page for operators                         │
┃                                                                                                      ┃ │   #198 Batch enqueue in one transaction                    │
┃  const queue = createQueue({ path: "./jobs.db", concurrency: 4 });                                   ┃ │                                                               │
┃                                                                                                      ┃ │                                                               │
┃  queue.handle("email.send", async (job, { signal, heartbeat }) => {                                  ┃ └───────────────────────────────────────────────────────────────┘
┃    const { to, template } = job.payload;                                                             ┃ ┌ 2 Issues · open · 7 ──────────────────────────────────────────┐
┃    await heartbeat();                                                                                ┃ │   #217 A lane with a dead job never says it is blocked       │
┃    await mailer.send({ to, html: await render(template, job.payload), idempotencyKey: job.id }, { sig┃ │   #212 `lantern ls` hides why a job died                     │
┃  ↳nal });                                                                                            ┃ │   #207 A stopped worker keeps its lease for 30 seconds       │
┃  });                                                                                                 ┃ │   #203 Purge by queue name                                   │
┃                                                                                                      ┃ │   #195 Windows: the WAL file stays locked after stop()       │
┃  await queue.enqueue("email.send", { to: "ada@example.com", template: "welcome" }, { delay: "5m", att┃ │   #188 Cron schedules                                        │
┃  ↳empts: 8 });                                                                                       ┃ │   #171 Document what a heartbeat costs                       │
┃  await queue.start();                                                                                ┃ │                                                               │
┃                                                                                                      ┃ │                                                               │
┗━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━ ↓ 96 more lines ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┛ └───────────────────────────────────────────────────────────────┘
────────────────────────────────────────────────── PROTOTYPE  A Flat tabs  B Code and Items  C Overview  v next layout ───────────────────────────────────────────────────
tab sidebar · 1/2 PRs/Issues · gf files · gh history · j k scroll · d u page · gg G ends · w wrap · o y link · R reload · / search · ? help · q back
