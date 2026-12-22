Home › acme/lantern                                                                      main @ d13402c · fetched 2s ago
 0 Code    1/2 Items · 7 PRs · 7 Issues
─ gf Files ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
┏ gr README.md ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━ ↑ 78 more lines ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┓
┃repository or account whose jobs must not overlap.                                                                    ┃
┃                                                                                                                      ┃
┃  await queue.enqueue("ledger.post", entry, { lane: `account:${entry.accountId}` });                                  ┃
┃                                                                                                                      ┃
┃Configuration                                                                                                         ┃
┃                                                                                                                      ┃
┃Every option has a default. Pass them to createQueue, or set the variable in the environment.                         ┃
┃                                                                                                                      ┃
┃Option         │ Variable               │ Default       │ What it does                                                ┃
┃───────────────┼────────────────────────┼───────────────┼─────────────────────────────────────────────────────────────┃
┃path           │ LANTERN_DB             │ ./lantern.db  │ the SQLite file; :memory: for tests                         ┃
┃concurrency    │ LANTERN_CONCURRENCY    │ cpus().length │ the most handlers that run at once                          ┃
┃leaseMs        │ LANTERN_LEASE_MS       │ 30000         │ how long a worker owns a job without a heartbeat            ┃
┃pollMs         │ LANTERN_POLL_MS        │ 250           │ how often an idle worker looks for work another process     ┃
┃               │                        │               │ added                                                       ┃
┃drainTimeout   │ LANTERN_DRAIN_TIMEOUT  │ 10000         │ how long stop() waits before it aborts                      ┃
┃retention.done │ LANTERN_RETENTION_DONE │ 1d            │ how long finished jobs stay                                 ┃
┃                                                                                                                      ┃
┃Command line                                                                                                          ┃
┃                                                                                                                      ┃
┃  $ lantern ls --queue email.send                                                                                     ┃
┃  ID        STATE   LANE           ATTEMPT  RUN AT                                                                    ┃
┃  01JF3K9P  leased  account:1841   1/8      now (pid 4127)                                                            ┃
┃  01JF3KA2  ready   account:1841   0/8      now                                                                       ┃
┃  01JF3KB7  dead    account:77     8/8      2h ago   SMTP 550: mailbox unavailable                                    ┃
┃                                                                                                                      ┃
┃  $ lantern replay 01JF3KB7                                                                                           ┃
┗━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━ ↓ 27 more lines ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┛
─ gh History · 42 ──────────────────────────────────────────────────────────────────────────────────────────────────────
────────────────────── PROTO  D Page and tabs  A Flat tabs  B Code and Items  C Overview  v next ───────────────────────
tab next pane · 1/2 PRs/Issues · j k scroll · d u page · gg G ends · o y link · R reload · / search · ? help · q back
