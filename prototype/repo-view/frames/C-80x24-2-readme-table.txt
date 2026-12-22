Home › acme/lantern                              main @ d13402c · fetched 2s ago
┏ README.md ━━━━━━━━━━━━━━━━━━━ ↑ 42 more lines ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┓
┃drainTimeout, and whatever has not finished goes back to ready.               ┃
┃                                                                              ┃
┃How a job runs                                                                ┃
┃                                                                              ┃
┃1. enqueue writes the job as ready, or as scheduled when it carries a delay.  ┃
┃2. The scheduler leases the oldest ready job of each lane for leaseMs.        ┃
┃3. The handler runs. A heartbeat extends its lease.                           ┃
┃4. A handler that returns completes the job. One that throws retries it with  ┃
┃   backoff.                                                                   ┃
┃5. A job out of attempts becomes dead, and stays until you replay or purge it.┃
┃                                                                              ┃
┃State     │ Meaning    │ Leaves it   │ Kept for    │ Visible in  │ Counted by ┃
┃          │            │ when        │             │ lantern ls  │ queue.depth┃
┃          │            │             │             │             │ ()         ┃
┃──────────┼────────────┼─────────────┼─────────────┼─────────────┼────────────┃
┗━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━ ↓ 98 more lines ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┛
─ gf Files ─────────────────────────────────────────────────────────────────────
─ gh History · 42 ──────────────────────────────────────────────────────────────
─ 1 PRs · open · 7 ─────────────────────────────────────────────────────────────
─ 2 Issues · open · 7 ──────────────────────────────────────────────────────────
── PROTO  D Page and tabs  A Flat tabs  B Code and Items  C Overview  v next ───
tab sidebar · 1/2 PRs/Issues · o y link · R reload · / search · ? help · q back
