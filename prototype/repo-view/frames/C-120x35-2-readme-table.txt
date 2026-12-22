Home › acme/lantern                                                                      main @ d13402c · fetched 2s ago
┏ README.md ━━━━━━━━━━━━━━━━ ↑ 90 more lines ━━━━━━━━━━━━━━━━━━━━━━━━━━━┓ ┌ gf Files ──────────────────────────────────┐
┃Snooze("10m") to put the job back without spending one.                ┃ │▸ .github/                                  │
┃                                                                       ┃ │▸ bench/                                    │
┃Lanes                                                                  ┃ │▸ docs/                                     │
┃                                                                       ┃ └───────────── ↓ 10 more lines ──────────────┘
┃A lane is an ordered sequence inside a queue: two jobs of one lane     ┃ ┌ gh History · 42 ───────────────────────────┐
┃never run at once. Use one lane for each customer, repository or       ┃ │   fix(scheduler): give a lease ba… 23m ago│
┃account whose jobs must not overlap.                                   ┃ │   feat(cli): list a dead job's las… 1h ago│
┃                                                                       ┃ │   docs: say when a lane blocks      3h ago│
┃  await queue.enqueue("ledger.post", entry, { lane: `account:${entry.ac┃ │   perf(storage): lease with one st… 7h ago│
┃  ↳countId}` });                                                       ┃ │   test: cover two workers racing … 13h ago│
┃                                                                       ┃ │   refactor(scheduler): move the w… 21h ago│
┃Configuration                                                          ┃ │   chore(deps): bump typescript fro… 1d ago│
┃                                                                       ┃ │   fix(cli): keep the table aligned… 1d ago│
┃Every option has a default. Pass them to createQueue, or set the       ┃ └───────────── ↓ 34 more lines ──────────────┘
┃variable in the environment.                                           ┃ ┌ 1 PRs · open · 7 ──────────────────────────┐
┃                                                                       ┃ │   #219 feat(scheduler): wake a sle…    │
┃Option         │ Variable          │ Default       │ What it does      ┃ │   #218 Show a dead job's last erro…    │
┃───────────────┼───────────────────┼───────────────┼───────────────────┃ │   #216 refactor(storage): one prep…    │
┃path           │ LANTERN_DB        │ ./lantern.db  │ the SQLite file;  ┃ │   #215 chore(deps): bump actions/c…     │
┃               │                   │               │ :memory: for tests┃ │   #210 Cron schedules: enqueue a j…       │
┃concurrency    │ LANTERN_CONCURREN │ cpus().length │ the most handlers ┃ │   #205 docs: a page for operators      │
┃               │ CY                │               │ that run at once  ┃ └────────────── ↓ 1 more line ───────────────┘
┃leaseMs        │ LANTERN_LEASE_MS  │ 30000         │ how long a worker ┃ ┌ 2 Issues · open · 7 ───────────────────────┐
┃               │                   │               │ owns a job without┃ │   #217 A lane with a dead job never says …│
┃               │                   │               │ a heartbeat       ┃ │   #212 `lantern ls` hides why a job died  │
┃pollMs         │ LANTERN_POLL_MS   │ 250           │ how often an idle ┃ │   #207 A stopped worker keeps its lease f…│
┃               │                   │               │ worker looks for  ┃ │   #203 Purge by queue name                │
┃               │                   │               │ work another      ┃ │   #195 Windows: the WAL file stays locked…│
┃               │                   │               │ process added     ┃ │   #188 Cron schedules                     │
┃drainTimeout   │ LANTERN_DRAIN_TIM │ 10000         │ how long stop()   ┃ │   #171 Document what a heartbeat costs    │
┗━━━━━━━━━━━━━━━━━━━━━━━━━━━ ↓ 47 more lines ━━━━━━━━━━━━━━━━━━━━━━━━━━━┛ └────────────────────────────────────────────┘
────────────────────── PROTO  D Page and tabs  A Flat tabs  B Code and Items  C Overview  v next ───────────────────────
tab sidebar · 1/2 PRs/Issues · gf files · gh history · j k scroll · o y link · R reload · / search · ? help · q back
