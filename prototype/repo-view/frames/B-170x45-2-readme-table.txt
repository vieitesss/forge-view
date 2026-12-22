Home › acme/lantern                                                                                                                        main @ d13402c · fetched 2s ago
 0 Code    1/2 Items · 7 PRs · 7 Issues
┌ gf Files ────────────────────┐ ┏ gr README.md ━━━━━━━━━━━━━━━━━━━━━ ↑ 104 more lines ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┓ ┌ gh History · 42 ───────────────────────────┐
│▸ .github/                    │ ┃               │                        │               │ it aborts                     ┃ │   fix(scheduler): give a lease back when …│
│▸ bench/                      │ ┃retention.done │ LANTERN_RETENTION_DONE │ 1d            │ how long finished jobs stay   ┃ │  │ d13402c  ada · 23m ago                  │
│▸ docs/                       │ ┃                                                                                        ┃ │  │                                         │
│▸ examples/                   │ ┃Command line                                                                            ┃ │   feat(cli): list a dead job's last error…│
│▸ src/                        │ ┃                                                                                        ┃ │  │ 595c750  ada · 1h ago                   │
│▸ test/                       │ ┃  $ lantern ls --queue email.send                                                       ┃ │  │                                         │
│  .gitignore                  │ ┃  ID        STATE   LANE           ATTEMPT  RUN AT                                      ┃ │   docs: say when a lane blocks            │
│  CHANGELOG.md                │ ┃  01JF3K9P  leased  account:1841   1/8      now (pid 4127)                              ┃ │  │ 1548004  grace-h · 3h ago               │
│  LICENSE                     │ ┃  01JF3KA2  ready   account:1841   0/8      now                                         ┃ │  │                                         │
│  README.md                   │ ┃  01JF3KB7  dead    account:77     8/8      2h ago   SMTP 550: mailbox unavailable      ┃ │   perf(storage): lease with one statement…│
│  bun.lock                    │ ┃                                                                                        ┃ │  │ f2a8dd1  linus-b · 7h ago               │
│  package.json                │ ┃  $ lantern replay 01JF3KB7                                                             ┃ │  │                                         │
│  tsconfig.json               │ ┃  replayed 1 job                                                                        ┃ │   test: cover two workers racing for one …│
│                              │ ┃                                                                                        ┃ │  │ b82e323  linus-b · 13h ago              │
│                              │ ┃• lantern ls lists jobs.                                                                ┃ │  │                                         │
│                              │ ┃• lantern replay <id> makes a dead job ready again, with its attempts reset.            ┃ │   refactor(scheduler): move the wake time…│
│                              │ ┃• lantern purge --state dead --older-than 30d deletes them.                             ┃ │  │ 6dc126c  ada · 21h ago                  │
│                              │ ┃• lantern doctor checks the file's integrity, its WAL size and its leases.              ┃ │  │                                         │
│                              │ ┃                                                                                        ┃ │   chore(deps): bump typescript from 5.9.2…│
│                              │ ┃Observability                                                                           ┃ │  │ eee9066  dependabot · 1d ago            │
│                              │ ┃                                                                                        ┃ │  │                                         │
│                              │ ┃Lantern emits one event for each state change. Subscribe to forward them:               ┃ │   fix(cli): keep the table aligned with a…│
│                              │ ┃                                                                                        ┃ │  │ 7b2f9ae  grace-h · 1d ago               │
│                              │ ┃  queue.on("settled", ({ job, outcome, durationMs }) => {                               ┃ │  │                                         │
│                              │ ┃    metrics.histogram("lantern.duration", durationMs, { queue: job.name, outcome });    ┃ │   feat: snooze a job without spending an …│
│                              │ ┃  });                                                                                   ┃ │  │ 435ed7c  ada · 2d ago                   │
│                              │ ┃                                                                                        ┃ │  │                                         │
│                              │ ┃Contributing                                                                            ┃ │   feat(telemetry): export spans over OTLP…│
│                              │ ┃                                                                                        ┃ │  │ 9ea785e  margaret · 2d ago              │
│                              │ ┃Run bun install, then bun run check. Read docs/architecture.md before you touch the     ┃ │  │                                         │
│                              │ ┃scheduler: its lease rules are easy to break and hard to test by hand.                  ┃ │   fix(storage): sweep done jobs in chunks…│
│                              │ ┃                                                                                        ┃ │  │ 379bf27  linus-b · 3d ago               │
│                              │ ┃1. Open an issue first for anything larger than a bug fix.                              ┃ │  │                                         │
│                              │ ┃2. Keep one change in each pull request.                                                ┃ │   docs(adr): record why Lantern leases an…│
│                              │ ┃3. Add a line to CHANGELOG.md for anything a user can see.                              ┃ │  │ d58ecf1  ada · 4d ago                   │
│                              │ ┃                                                                                        ┃ │  │                                         │
│                              │ ┃License                                                                                 ┃ │   test(lanes): name each case after the r…│
│                              │ ┃                                                                                        ┃ │  │ 7cf8234  grace-h · 5d ago               │
│                              │ ┃MIT © Acme                                                                              ┃ │  │                                         │
└──────────────────────────────┘ ┗━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┛ └───────────── ↓ 87 more lines ──────────────┘
────────────────────────────────────────────────── PROTOTYPE  A Flat tabs  B Code and Items  C Overview  v next layout ───────────────────────────────────────────────────
tab next pane · 1/2 PRs/Issues · j k scroll · d u page · gg G ends · w wrap · F H hide · o y link · R reload · / search · ? help · q back
