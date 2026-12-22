Home › acme/lantern                                                                                                    main @ d13402c · fetched 1s ago
 1 Code    2 PRs · open · 7    3 Issues · open · 7
 ┌ H History · 42 ──────────────────────────┐ ┏ README.md ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┓
 │   fix(scheduler): give a lease back whe…│ ┃Lantern                                                                                              ┃
 │  │ d13402c  ada · 23m ago                │ ┃                                                                                                     ┃
 │  │                                       │ ┃A small, durable job queue for Bun and SQLite. Lantern keeps every job in one file, runs handlers in ┃
 │   feat(cli): list a dead job's last err…│ ┃the process that enqueued them, and never needs a broker.                                            ┃
 │  │ 595c750  ada · 1h ago                 │ ┃                                                                                                     ┃
 │  │                                       │ ┃│ Status: used in production by two teams. The storage format is stable since v2.0; the scheduler API┃
 │   docs: say when a lane blocks          │ ┃│ may still change before v3.                                                                        ┃
 │  │ 1548004  grace-h · 3h ago             │ ┃                                                                                                     ┃
 │  │                                       │ ┃• Install                                                                                            ┃
 │   perf(storage): lease with one stateme…│ ┃• Quick start                                                                                        ┃
 │  │ f2a8dd1  linus-b · 7h ago             │ ┃• How a job runs                                                                                     ┃
 │  │                                       │ ┃• Configuration                                                                                      ┃
 └──────────── ↓ 114 more lines ────────────┘ ┃• Command line                                                                                       ┃
 ┌ F Files · main ──────────────────────────┐ ┃• Contributing                                                                                       ┃
 │▸ .github/                                │ ┃                                                                                                     ┃
 │▸ bench/                                  │ ┃Install                                                                                              ┃
 │▸ docs/                                   │ ┃                                                                                                     ┃
 │▸ examples/                               │ ┃  bun add @acme/lantern                                                                              ┃
 │▸ src/                                    │ ┃                                                                                                     ┃
 │▸ test/                                   │ ┃Lantern needs Bun 1.3 or later. It has no runtime dependencies.                                      ┃
 │  .gitignore                              │ ┃                                                                                                     ┃
 │  CHANGELOG.md                            │ ┃Quick start                                                                                          ┃
 │  LICENSE                                 │ ┃                                                                                                     ┃
 │  README.md                               │ ┃Create a queue, register a handler, and enqueue work:                                                ┃
 │  bun.lock                                │ ┃                                                                                                     ┃
 │  package.json                            │ ┃  import { createQueue } from "@acme/lantern";                                                       ┃
 └───────────── ↓ 1 more line ──────────────┘ ┗━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━ ↓ 110 more lines ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┛
───────────────────────────────────── PROTO  D Page and tabs  A Flat tabs  B Code and Items  C Overview  v next ──────────────────────────────────────
tab focus · H history · F files · j k scroll · d u page · gg G ends · w wrap · 1-3 tabs · o y link · R reload · / search · ? help · q back
