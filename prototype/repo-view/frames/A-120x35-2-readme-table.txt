Home › acme/lantern                                                                      main @ d13402c · fetched 2s ago
 1 README    2 Files    3 History    4 PRs · open · 7    5 Issues · open · 7
┏ README.md ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━ ↑ 84 more lines ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┓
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
┃  replayed 1 job                                                                                                      ┃
┃                                                                                                                      ┃
┃• lantern ls lists jobs.                                                                                              ┃
┃• lantern replay <id> makes a dead job ready again, with its attempts reset.                                          ┃
┃• lantern purge --state dead --older-than 30d deletes them.                                                           ┃
┃• lantern doctor checks the file's integrity, its WAL size and its leases.                                            ┃
┃                                                                                                                      ┃
┃Observability                                                                                                         ┃
┗━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━ ↓ 19 more lines ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┛
───────────────────────── PROTOTYPE  A Flat tabs  B Code and Items  C Overview  v next layout ──────────────────────────
1-5 tabs · j k scroll · d u page · gg G ends · w wrap · o y link · R reload · / search · ? help · q back
