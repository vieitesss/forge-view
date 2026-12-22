Home › acme/lantern                              main @ d13402c · fetched 2s ago
 1 README    2 Files    3 History    4 PRs · open · 7    5 Issues · open · 7
┏ README.md ━━━━━━━━━━━━━━━━━━━ ↑ 54 more lines ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┓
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
┃          │            │ the lease   │             │ worker's    │            ┃
┃          │            │ expires     │             │ pid         │            ┃
┃done      │ the        │ the sweeper │ retention.d │ only with   │ no         ┃
┃          │ handler    │ deletes it  │ one (1 day) │ --all       │            ┃
┃          │ returned   │             │             │             │            ┃
┃dead      │ out of     │ you replay  │ forever     │ yes, in red │ no         ┃
┃          │ attempts   │ or purge it │             │             │            ┃
┃                                                                              ┃
┗━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━ ↓ 83 more lines ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┛
───── PROTOTYPE  A Flat tabs  B Code and Items  C Overview  v next layout ──────
1-5 tabs · j k scroll · o y link · R reload · / search · ? help · q back
