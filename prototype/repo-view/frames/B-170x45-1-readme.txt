Home › acme/lantern                                                                                                                        main @ d13402c · fetched 1s ago
 0 Code    1/2 Items · 7 PRs · 7 Issues
┌ gf Files ────────────────────┐ ┏ gr README.md ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┓ ┌ gh History · 42 ───────────────────────────┐
│▸ .github/                    │ ┃Lantern                                                                                 ┃ │   fix(scheduler): give a lease back when …│
│▸ bench/                      │ ┃                                                                                        ┃ │  │ d13402c  ada · 23m ago                  │
│▸ docs/                       │ ┃A small, durable job queue for Bun and SQLite. Lantern keeps every job in one file, runs┃ │  │                                         │
│▸ examples/                   │ ┃handlers in the process that enqueued them, and never needs a broker.                   ┃ │   feat(cli): list a dead job's last error…│
│▸ src/                        │ ┃                                                                                        ┃ │  │ 595c750  ada · 1h ago                   │
│▸ test/                       │ ┃│ Status: used in production by two teams. The storage format is stable since v2.0; the ┃ │  │                                         │
│  .gitignore                  │ ┃│ scheduler API may still change before v3.                                             ┃ │   docs: say when a lane blocks            │
│  CHANGELOG.md                │ ┃                                                                                        ┃ │  │ 1548004  grace-h · 3h ago               │
│  LICENSE                     │ ┃• Install                                                                               ┃ │  │                                         │
│  README.md                   │ ┃• Quick start                                                                           ┃ │   perf(storage): lease with one statement…│
│  bun.lock                    │ ┃• How a job runs                                                                        ┃ │  │ f2a8dd1  linus-b · 7h ago               │
│  package.json                │ ┃• Configuration                                                                         ┃ │  │                                         │
│  tsconfig.json               │ ┃• Command line                                                                          ┃ │   test: cover two workers racing for one …│
│                              │ ┃• Contributing                                                                          ┃ │  │ b82e323  linus-b · 13h ago              │
│                              │ ┃                                                                                        ┃ │  │                                         │
│                              │ ┃Install                                                                                 ┃ │   refactor(scheduler): move the wake time…│
│                              │ ┃                                                                                        ┃ │  │ 6dc126c  ada · 21h ago                  │
│                              │ ┃  bun add @acme/lantern                                                                 ┃ │  │                                         │
│                              │ ┃                                                                                        ┃ │   chore(deps): bump typescript from 5.9.2…│
│                              │ ┃Lantern needs Bun 1.3 or later. It has no runtime dependencies.                         ┃ │  │ eee9066  dependabot · 1d ago            │
│                              │ ┃                                                                                        ┃ │  │                                         │
│                              │ ┃Quick start                                                                             ┃ │   fix(cli): keep the table aligned with a…│
│                              │ ┃                                                                                        ┃ │  │ 7b2f9ae  grace-h · 1d ago               │
│                              │ ┃Create a queue, register a handler, and enqueue work:                                   ┃ │  │                                         │
│                              │ ┃                                                                                        ┃ │   feat: snooze a job without spending an …│
│                              │ ┃  import { createQueue } from "@acme/lantern";                                          ┃ │  │ 435ed7c  ada · 2d ago                   │
│                              │ ┃                                                                                        ┃ │  │                                         │
│                              │ ┃  const queue = createQueue({ path: "./jobs.db", concurrency: 4 });                     ┃ │   feat(telemetry): export spans over OTLP…│
│                              │ ┃                                                                                        ┃ │  │ 9ea785e  margaret · 2d ago              │
│                              │ ┃  queue.handle("email.send", async (job, { signal, heartbeat }) => {                    ┃ │  │                                         │
│                              │ ┃    const { to, template } = job.payload;                                               ┃ │   fix(storage): sweep done jobs in chunks…│
│                              │ ┃    await heartbeat();                                                                  ┃ │  │ 379bf27  linus-b · 3d ago               │
│                              │ ┃    await mailer.send({ to, html: await render(template, job.payload), idempotencyKey: j┃ │  │                                         │
│                              │ ┃  ↳ob.id }, { signal });                                                                ┃ │   docs(adr): record why Lantern leases an…│
│                              │ ┃  });                                                                                   ┃ │  │ d58ecf1  ada · 4d ago                   │
│                              │ ┃                                                                                        ┃ │  │                                         │
│                              │ ┃  await queue.enqueue("email.send", { to: "ada@example.com", template: "welcome" }, { de┃ │   test(lanes): name each case after the r…│
│                              │ ┃  ↳lay: "5m", attempts: 8 });                                                           ┃ │  │ 7cf8234  grace-h · 5d ago               │
│                              │ ┃  await queue.start();                                                                  ┃ │  │                                         │
└──────────────────────────────┘ ┗━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━ ↓ 104 more lines ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┛ └───────────── ↓ 87 more lines ──────────────┘
────────────────────────────────────────────────── PROTOTYPE  A Flat tabs  B Code and Items  C Overview  v next layout ───────────────────────────────────────────────────
tab next pane · 1/2 PRs/Issues · j k scroll · d u page · gg G ends · w wrap · F H hide · o y link · R reload · / search · ? help · q back
