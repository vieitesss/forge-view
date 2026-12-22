Home › acme/lantern                                                                                                    main @ d13402c · fetched 9s ago
 1 Code    2 PRs · open · 7    3 Issues · open · 7
 ┌ H History · 42 ──────────────────────────┐ ┌ README.md ──────────────────────────────────────────────────────────────────────────────────────────┐
 │   fix(scheduler): give a lease back whe…│ │Lantern                                                                                              │
 │  │ d13402c  ada · 23m ago                │ │                                                                                                     │
 │  │                                       │ │A small, durable job queue for Bun and SQLite. Lantern keeps every job in one file, runs handlers in │
 │   feat(cli): list a dead job's last err…│ │the process that enqueued them, and never needs a broker.                                            │
 │  │ 595c750  ada · 1h ago                 │ │                                                                                                     │
 │  │                                       │ ││ Status: used in production by two teams. The storage format is stable since v2.0; the scheduler API│
 │   docs: say when a lane blocks          │ ││ may still change before v3.                                                                        │
 │  │ 1548004  grace-h · 3h ago             │ │                                                                                                     │
 │  │                                       │ │• Install                                                                                            │
 │   perf(storage): lease with one stateme…│ │• Quick start                                                                                        │
 │  │ f2a8dd1  linus-b · 7h ago             │ │• How a job runs                                                                                     │
 │  │                                       │ │• Configuration                                                                                      │
 └──────────── ↓ 114 more lines ────────────┘ │• Command line                                                                                       │
 ┏ F Files · main ↑ 1 more line ━━━━━━━━━━━━┓ │• Contributing                                                                                       │
 ┃▸ bench/                                  ┃ │                                                                                                     │
 ┃▸ docs/                                   ┃ │Install                                                                                              │
 ┃▸ examples/                               ┃ │                                                                                                     │
 ┃▾ src/                                    ┃ │  bun add @acme/lantern                                                                              │
 ┃  ▸ cli/                                  ┃ │                                                                                                     │
 ┃  ▸ scheduler/                            ┃ │Lantern needs Bun 1.3 or later. It has no runtime dependencies.                                      │
 ┃  ▸ storage/                              ┃ │                                                                                                     │
 ┃  ▸ telemetry/exporters/otlp/             ┃ │Quick start                                                                                          │
 ┃    backoff.ts                            ┃ │                                                                                                     │
 ┃    errors.ts                             ┃ │Create a queue, register a handler, and enqueue work:                                                │
 ┃    index.ts                              ┃ │                                                                                                     │
 ┃    queue.ts                              ┃ │  import { createQueue } from "@acme/lantern";                                                       │
 ┗━━━━━━━━━━━━━ ↓ 9 more lines ━━━━━━━━━━━━━┛ └───────────────────────────────────────── ↓ 110 more lines ──────────────────────────────────────────┘
───────────────────────────────────── PROTO  D Page and tabs  A Flat tabs  B Code and Items  C Overview  v next ──────────────────────────────────────
tab focus · H history · F files · j k move · enter open · space fold · h l fold/unfold · 1-3 tabs · o y link · R reload · / search · ? help · q back
