Home › acme/lantern                              main @ d13402c · fetched 2s ago
 0 Code    1/2 Items · 7 PRs · 7 Issues
─ gf Files ─────────────────────────────────────────────────────────────────────
┏ gr README.md ━━━━━━━━━━━━━━━━ ↑ 48 more lines ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┓
┃3. The handler runs. A heartbeat extends its lease.                           ┃
┃4. A handler that returns completes the job. One that throws retries it with  ┃
┃   backoff.                                                                   ┃
┃5. A job out of attempts becomes dead, and stays until you replay or purge it.┃
┃                                                                              ┃
┃State     │ Meaning    │ Leaves it   │ Kept for    │ Visible in  │ Counted by ┃
┃          │            │ when        │             │ lantern ls  │ queue.depth┃
┃          │            │             │             │             │ ()         ┃
┃──────────┼────────────┼─────────────┼─────────────┼─────────────┼────────────┃
┃scheduled │ waits for  │ the clock   │ until it    │ yes, with   │ no         ┃
┃          │ its time   │ reaches     │ runs        │ --scheduled │            ┃
┃          │            │ run_at      │             │             │            ┃
┃ready     │ can run    │ a worker    │ until it    │ yes         │ yes        ┃
┃          │ now        │ leases it   │ runs        │             │            ┃
┃leased    │ a handler  │ the handler │ until it    │ yes, with   │ yes        ┃
┃          │ has it     │ settles, or │ settles     │ its         │            ┃
┗━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━ ↓ 91 more lines ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┛
─ gh History · 42 ──────────────────────────────────────────────────────────────
───── PROTOTYPE  A Flat tabs  B Code and Items  C Overview  v next layout ──────
tab next pane · o y link · R reload · / search · ? help · q back
