Home › acme/lantern                                                                                                    main @ d13402c · fetched 9s ago
 1 Code    2 PRs · open · 7    3 Issues · open · 7
 ┏ gh History · 42 ↑ 6 more lines ━━━━━━━━━━┓ ┌ README.md ──────────────────────────────────────────────────────────────────────────────────────────┐
 ┃   docs: say when a lane blocks          ┃ │Lantern                                                                                              │
 ┃  │ 1548004  grace-h · 3h ago             ┃ │                                                                                                     │
 ┃  │                                       ┃ │A small, durable job queue for Bun and SQLite. Lantern keeps every job in one file, runs handlers in │
 ┃   perf(storage): lease with one stateme…┃ │the process that enqueued them, and never needs a broker.                                            │
 ┃  │ f2a8dd1  linus-b · 7h ago             ┃ │                                                                                                     │
 ┃  │                                       ┃ ││ Status: used in production by two teams. The storage format is stable since v2.0; the scheduler API│
 ┃   test: cover two workers racing for on…┃ ││ may still change before v3.                                                                        │
 ┃  │ b82e323  linus-b · 13h ago            ┃ │                                                                                                     │
 ┃  │                                       ┃ │• Install                                                                                            │
 ┃   refactor(scheduler): move the wake ti…┃ │• Quick start                                                                                        │
 ┃    6dc126c  ada · 21h ago                ┃ │• How a job runs                                                                                     │
 ┃  │                                       ┃ │• Configuration                                                                                      │
 ┗━━━━━━━━━━━━ ↓ 108 more lines ━━━━━━━━━━━━┛ │• Command line                                                                                       │
 ┌ gf Files · main ↑ 1 more line ───────────┐ │• Contributing                                                                                       │
 │▸ bench/                                  │ │                                                                                                     │
 │▸ docs/                                   │ │Install                                                                                              │
 │▸ examples/                               │ │                                                                                                     │
 │▾ src/                                    │ │  bun add @acme/lantern                                                                              │
 │  ▸ cli/                                  │ │                                                                                                     │
 │  ▸ scheduler/                            │ │Lantern needs Bun 1.3 or later. It has no runtime dependencies.                                      │
 │  ▸ storage/                              │ │                                                                                                     │
 │  ▸ telemetry/exporters/otlp/             │ │Quick start                                                                                          │
 │    backoff.ts                            │ │                                                                                                     │
 │    errors.ts                             │ │Create a queue, register a handler, and enqueue work:                                                │
 │    index.ts                              │ │                                                                                                     │
 │    queue.ts                              │ │  import { createQueue } from "@acme/lantern";                                                       │
 └───────────── ↓ 9 more lines ─────────────┘ └───────────────────────────────────────── ↓ 110 more lines ──────────────────────────────────────────┘
───────────────────────────────────── PROTO  D Page and tabs  A Flat tabs  B Code and Items  C Overview  v next ──────────────────────────────────────
tab panes · 1-3 tabs · j k move · enter diff · d u page · gg G ends · H F hide · o y link · R reload · / search · ? help · q back
