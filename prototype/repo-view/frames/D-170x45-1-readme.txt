Home › acme/lantern                                                                                                                        main @ d13402c · fetched 1s ago
 1 Code    2 PRs · open · 7    3 Issues · open · 7
 ┌ H History · 42 ────────────────────────────────┐ ┏ README.md ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┓
 │   fix(scheduler): give a lease back when its …│ ┃Lantern                                                                                                            ┃
 │  │ d13402c  ada · 23m ago                      │ ┃                                                                                                                   ┃
 │  │                                             │ ┃A small, durable job queue for Bun and SQLite. Lantern keeps every job in one file, runs handlers in the process   ┃
 │   feat(cli): list a dead job's last error in …│ ┃that enqueued them, and never needs a broker.                                                                      ┃
 │  │ 595c750  ada · 1h ago                       │ ┃                                                                                                                   ┃
 │  │                                             │ ┃│ Status: used in production by two teams. The storage format is stable since v2.0; the scheduler API may still    ┃
 │   docs: say when a lane blocks                │ ┃│ change before v3.                                                                                                ┃
 │  │ 1548004  grace-h · 3h ago                   │ ┃                                                                                                                   ┃
 │  │                                             │ ┃• Install                                                                                                          ┃
 │   perf(storage): lease with one statement ins…│ ┃• Quick start                                                                                                      ┃
 │  │ f2a8dd1  linus-b · 7h ago                   │ ┃• How a job runs                                                                                                   ┃
 │  │                                             │ ┃• Configuration                                                                                                    ┃
 │   test: cover two workers racing for one lane │ ┃• Command line                                                                                                     ┃
 │  │ b82e323  linus-b · 13h ago                  │ ┃• Contributing                                                                                                     ┃
 │  │                                             │ ┃                                                                                                                   ┃
 │   refactor(scheduler): move the wake timer in…│ ┃Install                                                                                                            ┃
 │  │ 6dc126c  ada · 21h ago                      │ ┃                                                                                                                   ┃
 │  │                                             │ ┃  bun add @acme/lantern                                                                                            ┃
 └─────────────── ↓ 108 more lines ───────────────┘ ┃                                                                                                                   ┃
 ┌ F Files · main ────────────────────────────────┐ ┃Lantern needs Bun 1.3 or later. It has no runtime dependencies.                                                    ┃
 │▸ .github/                                      │ ┃                                                                                                                   ┃
 │▸ bench/                                        │ ┃Quick start                                                                                                        ┃
 │▸ docs/                                         │ ┃                                                                                                                   ┃
 │▸ examples/                                     │ ┃Create a queue, register a handler, and enqueue work:                                                              ┃
 │▸ src/                                          │ ┃                                                                                                                   ┃
 │▸ test/                                         │ ┃  import { createQueue } from "@acme/lantern";                                                                     ┃
 │  .gitignore                                    │ ┃                                                                                                                   ┃
 │  CHANGELOG.md                                  │ ┃  const queue = createQueue({ path: "./jobs.db", concurrency: 4 });                                                ┃
 │  LICENSE                                       │ ┃                                                                                                                   ┃
 │  README.md                                     │ ┃  queue.handle("email.send", async (job, { signal, heartbeat }) => {                                               ┃
 │  bun.lock                                      │ ┃    const { to, template } = job.payload;                                                                          ┃
 │  package.json                                  │ ┃    await heartbeat();                                                                                             ┃
 │  tsconfig.json                                 │ ┃    await mailer.send({ to, html: await render(template, job.payload), idempotencyKey: job.id }, { signal });      ┃
 │                                                │ ┃  });                                                                                                              ┃
 │                                                │ ┃                                                                                                                   ┃
 │                                                │ ┃  await queue.enqueue("email.send", { to: "ada@example.com", template: "welcome" }, { delay: "5m", attempts: 8 }); ┃
 │                                                │ ┃  await queue.start();                                                                                             ┃
 │                                                │ ┃                                                                                                                   ┃
 │                                                │ ┃The queue drains on SIGTERM: running jobs get signal aborted after drainTimeout, and whatever has not finished goes┃
 └────────────────────────────────────────────────┘ ┗━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━ ↓ 93 more lines ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┛
─────────────────────────────────────────────── PROTO  D Page and tabs  A Flat tabs  B Code and Items  C Overview  v next ────────────────────────────────────────────────
tab focus · H history · F files · j k scroll · d u page · gg G ends · w wrap · 1-3 tabs · o y link · R reload · / search · ? help · q back
