# Lantern

A small, durable job queue for Bun and SQLite. Lantern keeps every job in one file, runs handlers in the process that enqueued them, and never needs a broker.

> **Status:** used in production by two teams. The storage format is stable since `v2.0`; the scheduler API may still change before `v3`.

- [Install](#install)
- [Quick start](#quick-start)
- [How a job runs](#how-a-job-runs)
- [Configuration](#configuration)
- [Command line](#command-line)
- [Contributing](#contributing)

## Install

```sh
bun add @acme/lantern
```

Lantern needs Bun 1.3 or later. It has no runtime dependencies.

## Quick start

Create a queue, register a handler, and enqueue work:

```ts
import { createQueue } from "@acme/lantern";

const queue = createQueue({ path: "./jobs.db", concurrency: 4 });

queue.handle("email.send", async (job, { signal, heartbeat }) => {
  const { to, template } = job.payload;
  await heartbeat();
  await mailer.send({ to, html: await render(template, job.payload), idempotencyKey: job.id }, { signal });
});

await queue.enqueue("email.send", { to: "ada@example.com", template: "welcome" }, { delay: "5m", attempts: 8 });
await queue.start();
```

The queue drains on `SIGTERM`: running jobs get `signal` aborted after `drainTimeout`, and whatever has not finished goes back to `ready`.

## How a job runs

1. `enqueue` writes the job as `ready`, or as `scheduled` when it carries a delay.
2. The scheduler leases the oldest ready job of each lane for `leaseMs`.
3. The handler runs. A `heartbeat` extends its lease.
4. A handler that returns completes the job. One that throws retries it with backoff.
5. A job out of attempts becomes `dead`, and stays until you replay or purge it.

| State | Meaning | Leaves it when | Kept for | Visible in `lantern ls` | Counted by `queue.depth()` |
|---|---|---|---|---|---|
| `scheduled` | waits for its time | the clock reaches `run_at` | until it runs | yes, with `--scheduled` | no |
| `ready` | can run now | a worker leases it | until it runs | yes | yes |
| `leased` | a handler has it | the handler settles, or the lease expires | until it settles | yes, with its worker's pid | yes |
| `done` | the handler returned | the sweeper deletes it | `retention.done` (1 day) | only with `--all` | no |
| `dead` | out of attempts | you replay or purge it | forever | yes, in red | no |

### Retries

The delay before attempt `n` is `min(cap, base * 2 ** n)`, with full jitter:

```ts
export function backoff(attempt: number, { base = 1_000, cap = 15 * 60_000 } = {}): number {
  const ceiling = Math.min(cap, base * 2 ** attempt);
  return Math.floor(Math.random() * ceiling);
}
```

Throw `new Fatal(message)` to skip the remaining attempts. Throw `new Snooze("10m")` to put the job back without spending one.

### Lanes

A lane is an ordered sequence inside a queue: two jobs of one lane never run at once. Use one lane for each customer, repository or account whose jobs must not overlap.

```ts
await queue.enqueue("ledger.post", entry, { lane: `account:${entry.accountId}` });
```

## Configuration

Every option has a default. Pass them to `createQueue`, or set the variable in the environment.

| Option | Variable | Default | What it does |
|---|---|---|---|
| `path` | `LANTERN_DB` | `./lantern.db` | the SQLite file; `:memory:` for tests |
| `concurrency` | `LANTERN_CONCURRENCY` | `cpus().length` | the most handlers that run at once |
| `leaseMs` | `LANTERN_LEASE_MS` | `30000` | how long a worker owns a job without a heartbeat |
| `pollMs` | `LANTERN_POLL_MS` | `250` | how often an idle worker looks for work another process added |
| `drainTimeout` | `LANTERN_DRAIN_TIMEOUT` | `10000` | how long `stop()` waits before it aborts |
| `retention.done` | `LANTERN_RETENTION_DONE` | `1d` | how long finished jobs stay |

## Command line

```console
$ lantern ls --queue email.send
ID        STATE   LANE           ATTEMPT  RUN AT
01JF3K9P  leased  account:1841   1/8      now (pid 4127)
01JF3KA2  ready   account:1841   0/8      now
01JF3KB7  dead    account:77     8/8      2h ago   SMTP 550: mailbox unavailable

$ lantern replay 01JF3KB7
replayed 1 job
```

- `lantern ls` lists jobs.
- `lantern replay <id>` makes a dead job ready again, with its attempts reset.
- `lantern purge --state dead --older-than 30d` deletes them.
- `lantern doctor` checks the file's integrity, its WAL size and its leases.

## Observability

Lantern emits one event for each state change. Subscribe to forward them:

```ts
queue.on("settled", ({ job, outcome, durationMs }) => {
  metrics.histogram("lantern.duration", durationMs, { queue: job.name, outcome });
});
```

## Contributing

Run `bun install`, then `bun run check`. Read [docs/architecture.md](docs/architecture.md) before you touch the scheduler: its lease rules are easy to break and hard to test by hand.

1. Open an issue first for anything larger than a bug fix.
2. Keep one change in each pull request.
3. Add a line to `CHANGELOG.md` for anything a user can see.

## License

MIT © Acme
