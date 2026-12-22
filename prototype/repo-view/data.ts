// PROTOTYPE, throwaway (GitHub issue #82). The fake repository every layout draws: one README, one
// tree, one history and one set of Items, all made up here. Nothing in this folder reads the network,
// `gh` or a store file.

import type { ChangedFile, Commit, Item, ItemDetail, ListedPR, RepoItems } from "../../src/github/index.ts";
import README from "./README.fake.md" with { type: "text" };

export const REPO = "acme/lantern";
export const URL = `https://github.com/${REPO}`;
export const BRANCH = "main";
const NOW = Date.now();
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const at = (ms: number): string => new Date(NOW - ms).toISOString();

// ---- The tree ----

/** What the prototype says of a file it will not draw, as the issue asks for binary and huge files. */
export type Contents = { kind: "text"; text: string } | { kind: "refused"; why: string };

const QUEUE = `import { Database } from "bun:sqlite";

import { backoff, type BackoffOptions } from "./backoff.ts";
import { Fatal, Snooze } from "./errors.ts";
import { createScheduler, type Scheduler } from "./scheduler/scheduler.ts";
import { migrate } from "./storage/migrate.ts";
import type { Handler, Job, JobId, JobState, QueueEvents } from "./types.ts";

/** What \`createQueue\` takes. Every option has a default. */
export interface QueueOptions {
  /** The SQLite file, or \`:memory:\`. */
  path?: string;
  /** The most handlers that run at once. */
  concurrency?: number;
  /** How long a worker owns a job without a heartbeat. */
  leaseMs?: number;
  backoff?: BackoffOptions;
}

export interface Queue {
  handle<T>(name: string, handler: Handler<T>): void;
  enqueue<T>(name: string, payload: T, options?: EnqueueOptions): Promise<JobId>;
  on<K extends keyof QueueEvents>(event: K, listener: (value: QueueEvents[K]) => void): () => void;
  start(): Promise<void>;
  stop(): Promise<void>;
  depth(): number;
}

export interface EnqueueOptions {
  lane?: string;
  delay?: number | string;
  attempts?: number;
}

const INSERT = \`
  INSERT INTO job (id, name, lane, payload, state, attempts, run_at)
  VALUES ($id, $name, $lane, $payload, $state, $attempts, $runAt)
\`;

const DEFAULT_ATTEMPTS = 8;

export function createQueue(options: QueueOptions = {}): Queue {
  const db = new Database(options.path ?? "./lantern.db", { create: true, strict: true });
  db.run("PRAGMA journal_mode = WAL");
  db.run("PRAGMA busy_timeout = 5000");
  migrate(db);

  const handlers = new Map<string, Handler<unknown>>();
  const listeners = new Map<keyof QueueEvents, Set<(value: never) => void>>();
  const insert = db.query(INSERT);
  let scheduler: Scheduler | null = null;

  /** Puts one job's outcome in the file, and tells whoever listens. */
  function settle(job: Job, outcome: JobState, durationMs: number): void {
    db.query("UPDATE job SET state = ?, settled_at = ? WHERE id = ?").run(outcome, Date.now(), job.id);
    for (const listener of listeners.get("settled") ?? []) listener({ job, outcome, durationMs } as never);
  }

  async function run(job: Job, signal: AbortSignal): Promise<void> {
    const handler = handlers.get(job.name);
    if (handler === undefined) throw new Fatal(\`no handler for \${job.name}\`);
    const started = performance.now();
    try {
      await handler(job, { signal, heartbeat: () => scheduler!.extend(job.id) });
      settle(job, "done", performance.now() - started);
    } catch (error) {
      if (error instanceof Snooze) return scheduler!.release(job.id, error.delayMs);
      const spent = error instanceof Fatal || job.attempt + 1 >= job.attempts;
      if (spent) return settle(job, "dead", performance.now() - started);
      // A retry keeps its lane's order: the next job of the lane waits for this one.
      scheduler!.release(job.id, backoff(job.attempt, options.backoff));
    }
  }

  return {
    handle: (name, handler) => void handlers.set(name, handler as Handler<unknown>),
    async enqueue(name, payload, { lane = "", delay = 0, attempts = DEFAULT_ATTEMPTS } = {}) {
      const id = Bun.randomUUIDv7() as JobId;
      const wait = typeof delay === "number" ? delay : parseDuration(delay);
      insert.run({ id, name, lane, payload: JSON.stringify(payload), state: wait > 0 ? "scheduled" : "ready", attempts, runAt: Date.now() + wait });
      scheduler?.wake();
      return id;
    },
    on(event, listener) {
      const set = listeners.get(event) ?? new Set();
      listeners.set(event, set.add(listener as (value: never) => void));
      return () => set.delete(listener as (value: never) => void);
    },
    async start() {
      scheduler = createScheduler(db, { concurrency: options.concurrency ?? navigator.hardwareConcurrency, leaseMs: options.leaseMs ?? 30_000, run });
      await scheduler.start();
    },
    stop: async () => scheduler?.stop(),
    depth: () => db.query<{ n: number }, []>("SELECT count(*) AS n FROM job WHERE state IN ('ready', 'leased')").get()?.n ?? 0,
  };
}

const UNITS: Record<string, number> = { ms: 1, s: 1_000, m: 60_000, h: 3_600_000, d: 86_400_000 };

/** \`5m\`, \`1h\`, \`250ms\`: a count and its unit. */
export function parseDuration(text: string): number {
  const match = /^(\\d+)(ms|s|m|h|d)$/.exec(text.trim());
  if (match === null) throw new TypeError(\`not a duration: \${JSON.stringify(text)}\`);
  return Number(match[1]) * UNITS[match[2]!]!;
}
`;

const ARCHITECTURE = `# Architecture

Lantern has three parts, and one rule between them: **only the scheduler changes a lease**.

| Part | Owns | Never does |
|---|---|---|
| \`src/queue.ts\` | the public API, handlers, events | touch a lease |
| \`src/scheduler/\` | leases, lanes, wake-ups | read a payload |
| \`src/storage/\` | the schema, migrations, the sweeper | decide what runs next |

## The lease

A lease is a row's \`leased_until\` and \`worker\`. A worker takes one with a single statement:

\`\`\`sql
UPDATE job SET state = 'leased', worker = $worker, leased_until = $until
WHERE id = (
  SELECT id FROM job AS candidate
  WHERE state = 'ready' AND run_at <= $now
    AND NOT EXISTS (SELECT 1 FROM job WHERE lane = candidate.lane AND lane <> '' AND state = 'leased')
  ORDER BY run_at LIMIT 1
)
RETURNING *;
\`\`\`

SQLite runs one writer at a time, so two workers never lease the same row.
`;

/** Something plausible for a file nobody wrote by hand, by its extension. */
function generated(path: string): string {
  const name = path.split("/").at(-1)!.replace(/\..*$/, "");
  const camel = name.replace(/-(\w)/g, (_, c: string) => c.toUpperCase());
  const type = camel[0]!.toUpperCase() + camel.slice(1);
  if (path.endsWith(".test.ts"))
    return `import { expect, test } from "bun:test";\n\nimport { createQueue } from "../src/queue.ts";\nimport { fakeClock } from "./helpers/clock.ts";\n\n${["runs the oldest job first", "keeps a lane in order", "gives a lease back when the worker stops"].map((words, i) => `test("${name}: ${words}", async () => {\n  const clock = fakeClock();\n  const queue = createQueue({ path: ":memory:", concurrency: ${i + 1} });\n  const seen: string[] = [];\n  queue.handle("note", async (job) => void seen.push(job.id));\n\n  const first = await queue.enqueue("note", { at: clock.now() });\n  const second = await queue.enqueue("note", { at: clock.now() + 1 });\n  await queue.start();\n\n  expect(seen).toEqual([first, second]);\n});\n`).join("\n")}`;
  if (path.endsWith(".ts"))
    return `import type { Database } from "bun:sqlite";\n\nimport type { Job, JobId } from "../types.ts";\n\n/** What \`${camel}\` needs from the queue that made it. */\nexport interface ${type}Options {\n  readonly concurrency: number;\n  readonly leaseMs: number;\n}\n\nexport class ${type} {\n  readonly #db: Database;\n  readonly #held = new Map<JobId, number>();\n\n  constructor(db: Database, readonly options: ${type}Options) {\n    this.#db = db;\n  }\n\n  /** The jobs this process holds now, oldest lease first. */\n  held(): JobId[] {\n    return [...this.#held].sort(([, a], [, b]) => a - b).map(([id]) => id);\n  }\n\n  take(job: Job, now = Date.now()): boolean {\n    if (this.#held.size >= this.options.concurrency) return false;\n    this.#held.set(job.id, now + this.options.leaseMs);\n    this.#db.query("UPDATE job SET leased_until = ? WHERE id = ?").run(now + this.options.leaseMs, job.id);\n    return true;\n  }\n\n  drop(id: JobId): void {\n    // A lease that already expired belongs to another worker: dropping it twice is no error.\n    this.#held.delete(id);\n  }\n}\n`;
  if (path.endsWith(".sql")) return `-- ${name}\nCREATE TABLE IF NOT EXISTS job (\n  id TEXT PRIMARY KEY,\n  name TEXT NOT NULL,\n  lane TEXT NOT NULL DEFAULT '',\n  payload TEXT NOT NULL,\n  state TEXT NOT NULL CHECK (state IN ('scheduled', 'ready', 'leased', 'done', 'dead')),\n  run_at INTEGER NOT NULL\n) STRICT;\n\nCREATE INDEX job_ready ON job (state, run_at) WHERE state = 'ready';\n`;
  if (path.endsWith(".yml")) return `name: ${name}\non:\n  push:\n    branches: [main]\n  pull_request:\n\njobs:\n  ${name}:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@v5\n      - uses: oven-sh/setup-bun@v2\n        with:\n          bun-version: 1.3.4\n      - run: bun install --frozen-lockfile\n      - run: bun run check\n`;
  if (path.endsWith(".json")) return `{\n  "name": "@acme/lantern",\n  "version": "2.7.1",\n  "type": "module",\n  "exports": "./src/index.ts",\n  "scripts": {\n    "check": "tsc --noEmit && bun test",\n    "bench": "bun bench/throughput.ts"\n  },\n  "devDependencies": {\n    "typescript": "^5.9.3"\n  }\n}\n`;
  if (path.endsWith(".md")) return `# ${type}\n\nNotes on \`${name}\`. This document is short on purpose: the code says the rest.\n\n- Read [architecture.md](architecture.md) first.\n- Every example runs as a test.\n\n\`\`\`ts\nconst queue = createQueue({ path: ":memory:" });\n\`\`\`\n`;
  return `# ${path}\nnode_modules/\n*.db\n*.db-wal\n*.db-shm\ndist/\n`;
}

/** Every path on the branch, in the order GitHub's recursive tree would send them. */
export const PATHS: readonly string[] = [
  ".github/workflows/check.yml", ".github/workflows/release.yml", ".github/dependabot.yml",
  "bench/throughput.ts", "bench/latency.ts", "bench/fixtures/ten-thousand-jobs.json",
  "docs/architecture.md", "docs/lanes.md", "docs/operations.md", "docs/images/state-machine.png",
  "docs/adr/0001-one-file.md", "docs/adr/0002-lease-not-lock.md", "docs/adr/0003-no-broker.md",
  "examples/email/index.ts", "examples/email/template.ts", "examples/webhooks/index.ts",
  "src/index.ts", "src/queue.ts", "src/types.ts", "src/errors.ts", "src/backoff.ts",
  "src/cli/main.ts", "src/cli/ls.ts", "src/cli/replay.ts", "src/cli/purge.ts", "src/cli/doctor.ts",
  "src/scheduler/scheduler.ts", "src/scheduler/lease.ts", "src/scheduler/lanes.ts", "src/scheduler/wake.ts",
  "src/storage/migrate.ts", "src/storage/sweeper.ts",
  "src/storage/migrations/0001-jobs.sql", "src/storage/migrations/0002-lanes.sql", "src/storage/migrations/0003-heartbeat.sql",
  "src/telemetry/exporters/otlp/exporter.ts", "src/telemetry/exporters/otlp/encode-a-batch-of-spans.ts",
  "test/queue.test.ts", "test/lanes.test.ts", "test/lease.test.ts", "test/backoff.test.ts", "test/helpers/clock.ts",
  ".gitignore", "CHANGELOG.md", "LICENSE", "README.md", "bun.lock", "package.json", "tsconfig.json",
];

const WRITTEN: Record<string, Contents> = {
  "README.md": { kind: "text", text: README },
  "src/queue.ts": { kind: "text", text: QUEUE },
  "docs/architecture.md": { kind: "text", text: ARCHITECTURE },
  "docs/images/state-machine.png": { kind: "refused", why: "Binary file · 184 KB" },
  "bench/fixtures/ten-thousand-jobs.json": { kind: "refused", why: "Too large to draw · 3.2 MB" },
};

export const contentsOf = (path: string): Contents => WRITTEN[path] ?? { kind: "text", text: generated(path) };

// ---- The history ----

const SUBJECTS: ReadonlyArray<readonly [string, string]> = [
  ["fix(scheduler): give a lease back when its worker stops mid-heartbeat (#214)", "ada"],
  ["feat(cli): list a dead job's last error in `lantern ls`", "ada"],
  ["docs: say when a lane blocks", "grace-h"],
  ["perf(storage): lease with one statement instead of a transaction (#209)", "linus-b"],
  ["test: cover two workers racing for one lane", "linus-b"],
  ["refactor(scheduler): move the wake timer into wake.ts", "ada"],
  ["chore(deps): bump typescript from 5.9.2 to 5.9.3 (#211)", "dependabot"],
  ["fix(cli): keep the table aligned with a wide lane name", "grace-h"],
  ["feat: snooze a job without spending an attempt (#201)", "ada"],
  ["feat(telemetry): export spans over OTLP, a batch at a time, with the queue's name and the job's lane as attributes", "margaret"],
  ["fix(storage): sweep done jobs in chunks so a large file never blocks a writer", "linus-b"],
  ["docs(adr): record why Lantern leases and does not lock", "ada"],
  ["test(lanes): name each case after the rule it proves", "grace-h"],
  ["refactor: read every duration through parseDuration", "ada"],
  ["fix: refuse a payload JSON cannot hold", "margaret"],
  ["ci: run the bench on a schedule, never on a push", "linus-b"],
  ["feat(cli): `lantern doctor` reports the WAL's size", "ada"],
  ["chore: release v2.7.1", "ada"],
];
const SHAS = Array.from({ length: 42 }, (_, i) => Bun.hash(`lantern-${i}`).toString(16).padStart(16, "0").repeat(3).slice(0, 40));

/** The default branch's commits, newest first. */
export const COMMITS: readonly Commit[] = SHAS.map((oid, i) => {
  const [headline, author] = SUBJECTS[i % SUBJECTS.length]!;
  const older = i < SUBJECTS.length ? headline : headline.replace(/ \(#\d+\)$/, "").replace("v2.7.1", `v2.${Math.max(0, 7 - Math.floor(i / 18))}.0`);
  return { oid, abbreviatedOid: oid.slice(0, 7), headline: older, author, committedDate: at(i * i * 50 * MINUTE + 23 * MINUTE), url: `${URL}/commit/${oid}` };
});
export const HEAD = COMMITS[0]!;

const LEASE_PATCH = `@@ -12,17 +12,24 @@ export class Lease {
   readonly #held = new Map<JobId, number>();
 
-  drop(id: JobId): void {
-    this.#held.delete(id);
+  /** Gives a lease back, unless another worker already has it. */
+  drop(id: JobId, now = Date.now()): boolean {
+    const until = this.#held.get(id);
+    if (until === undefined) return false;
+    this.#held.delete(id);
+    // An expired lease may already be someone else's: the row is theirs to write.
+    if (until <= now) return false;
+    return this.#db.query("UPDATE job SET state = 'ready', worker = NULL WHERE id = ? AND worker = ?").run(id, this.worker).changes > 0;
   }
 
   held(): JobId[] {
     return [...this.#held].sort(([, a], [, b]) => a - b).map(([id]) => id);
   }
@@ -58,6 +65,7 @@ export class Lease {
   async stop(): Promise<void> {
     clearInterval(this.#timer);
+    for (const id of this.held()) this.drop(id);
     await this.#drained;
   }
 }`;
const TEST_PATCH = `@@ -31,3 +31,14 @@ test("lease: keeps a lane in order", async () => {
   expect(seen).toEqual([first, second]);
 });
+
+test("lease: a worker that stops gives its jobs back", async () => {
+  const clock = fakeClock();
+  const lease = new Lease(db, { concurrency: 2, leaseMs: 30_000 });
+  lease.take(job, clock.now());
+
+  await lease.stop();
+
+  expect(stateOf(job.id)).toBe("ready");
+});`;
const LOG_PATCH = `@@ -1,5 +1,9 @@
 # Changelog
 
+## Unreleased
+
+- Fixed: a worker that stops in the middle of a heartbeat gives its lease back.
+
 ## 2.7.1
 
 - Fixed: \`lantern ls\` keeps its columns aligned.`;

/** A changed file, its totals counted off its own patch. */
const file = (path: string, patch: string): ChangedFile => {
  const count = (sign: string): number => patch.split("\n").filter((line) => line.startsWith(sign)).length;
  return { path, additions: count("+"), deletions: count("-"), patch };
};
const DIFF: readonly ChangedFile[] = [file("CHANGELOG.md", LOG_PATCH), file("src/scheduler/lease.ts", LEASE_PATCH), file("test/lease.test.ts", TEST_PATCH)];

const LS_PATCH = `@@ -18,8 +18,13 @@ export function ls(db: Database, options: LsOptions): string[] {
   const rows = db.query<Row, []>(SELECT).all();
-  const widths = columnWidths(rows, ["id", "state", "lane"]);
+  const widths = columnWidths(rows, ["id", "state", "lane", "lastError"]);
   return rows.map((row) => {
     const cells = [row.id, row.state, row.lane, \`\${row.attempt}/\${row.attempts}\`, when(row)];
+    // Only a dead job has nowhere else to say why: a retried one says it in its next attempt.
+    if (row.state === "dead" && row.lastError !== null) {
+      cells.push(cut(row.lastError.split("\\n")[0]!, options.columns - sum(widths)));
+    }
     return cells.map((cell, at) => cell.padEnd(widths[at] ?? 0)).join("  ");
   });
 }`;
const SQL_PATCH = `@@ -0,0 +1,2 @@
+ALTER TABLE job ADD COLUMN last_error TEXT;
+UPDATE job SET last_error = 'unknown (before 2.8)' WHERE state = 'dead';`;
const LANES_PATCH = `@@ -9,6 +9,14 @@
 A lane is an ordered sequence inside a queue.
 
+## When a lane blocks
+
+A lane runs one job at a time, in order. So a job that is **leased**, or waiting for its next
+attempt, holds back every job behind it. A **dead** job does not: the lane moves on without it.
+
+Use \`lantern ls --lane <name>\` to see what holds a lane.
+
 ## Naming a lane`;
const ONE_PATCH = `@@ -4,22 +4,17 @@ import type { Job } from "../types.ts";
-const NEXT = "SELECT id FROM job WHERE state = 'ready' AND run_at <= ? ORDER BY run_at LIMIT 1";
-const TAKE = "UPDATE job SET state = 'leased', worker = ?, leased_until = ? WHERE id = ?";
+const TAKE = \`
+  UPDATE job SET state = 'leased', worker = $worker, leased_until = $until
+  WHERE id = (SELECT id FROM job WHERE state = 'ready' AND run_at <= $now ORDER BY run_at LIMIT 1)
+  RETURNING *\`;
 
 export function lease(db: Database, worker: string, now: number, leaseMs: number): Job | null {
-  return db.transaction(() => {
-    const next = db.query<{ id: string }, [number]>(NEXT).get(now);
-    if (next === null) return null;
-    db.query(TAKE).run(worker, now + leaseMs, next.id);
-    return jobOf(db, next.id);
-  }).immediate();
+  return db.query<Job, LeaseParams>(TAKE).get({ worker, until: now + leaseMs, now });
 }`;
const BENCH_PATCH = `@@ -1,4 +1,4 @@
-// 41k jobs/s on an M2, 2.6.0
+// 58k jobs/s on an M2, 2.7.0
 import { createQueue } from "../src/queue.ts";
 `;

/** What each of the newest commits changed, and what its message says under its subject. */
const WRITTEN_COMMITS: ReadonlyArray<{ body: string; files: readonly ChangedFile[] }> = [
  {
    body: `A worker that stopped while a heartbeat was in flight kept its lease until the lease expired, so every job of that lane waited up to 30 seconds for nobody.

Lease.drop now writes the row back to ready, unless another worker already has it. Lease.stop drops everything the worker still holds before it waits for the drain.

A kill -9 still leaves the lease to expire: there is nobody left to give it back.

Closes #207.`,
    files: DIFF,
  },
  { body: "A dead job's row said it had died and never why. The first line of its last error now closes the row, cut to the terminal's width.", files: [file("src/cli/ls.ts", LS_PATCH), file("src/storage/migrations/0003-heartbeat.sql", SQL_PATCH)] },
  { body: "", files: [file("docs/lanes.md", LANES_PATCH)] },
  { body: "Two statements inside BEGIN IMMEDIATE held the write lock for two round trips. One UPDATE ... RETURNING holds it for one.\n\nThroughput goes from 41k to 58k jobs a second on an M2.", files: [file("bench/throughput.ts", BENCH_PATCH), file("src/scheduler/lease.ts", ONE_PATCH)] },
];

/** The files an older commit touched, picked and worded by its place, so no two show the same Diff. */
function olderFiles(index: number, headline: string): ChangedFile[] {
  const code = PATHS.filter((path) => /^(src|test|docs)\/.*\.(ts|md)$/.test(path));
  return Array.from({ length: 1 + (index % 4) }, (_, n) => {
    const path = code[(index * 7 + n * 5) % code.length]!;
    const start = 10 + ((index * 13 + n * 9) % 80);
    const added = 1 + ((index + n * 2) % 5);
    const note = path.endsWith(".md") ? "" : "  // ";
    const lines = Array.from({ length: added }, (_, i) => `+${note}${headline.replace(/`/g, "'")} (step ${i + 1} of ${added})`);
    return file(path, `@@ -${start},3 +${start},${2 + added} @@\n   take(job: Job, now = Date.now()): boolean {\n-    return this.#take(job, now, ${index});\n${lines.join("\n")}\n   }`);
  });
}

/** One commit as its Diff's header and pages show it: its whole message, its pull request, its files. */
export function detailOf(commit: Commit): { body: string; pr: number | null; files: readonly ChangedFile[] } {
  const index = COMMITS.indexOf(commit);
  const written = WRITTEN_COMMITS[index];
  const pr = /\(#(\d+)\)$/.exec(commit.headline)?.[1];
  return { body: written?.body ?? "", pr: pr === undefined ? null : Number(pr), files: written?.files ?? olderFiles(index, commit.headline) };
}

// ---- The Items ----

const BODY = `## What

A worker that stops while a heartbeat is in flight keeps its lease until it expires. Every job of that lane waits up to 30 seconds for nobody.

## How

- \`Lease.drop\` writes the row back to \`ready\` and says whether it did.
- \`Lease.stop\` drops what the worker still holds, before it waits for the drain.

\`\`\`ts
for (const id of this.held()) this.drop(id);
\`\`\`

| Case | Before | After |
|---|---|---|
| \`SIGTERM\` with an idle worker | 30 s | 0 s |
| \`SIGTERM\` during a heartbeat | 30 s | 0 s |
| \`kill -9\` | 30 s | 30 s |

Closes #207.
`;
const ISSUE_BODY = `### What happens

\`lantern ls\` prints a dead job with no reason, so I open the file with \`sqlite3\` to read \`last_error\`.

### What I expected

The last error on the job's row, cut to the terminal's width.

\`\`\`console
$ lantern ls
01JF3KB7  dead  account:77  8/8  2h ago
\`\`\`
`;

const item = (kind: Item["kind"], number: number, title: string, author: string, age: number, extra: Partial<Item> = {}): Item => ({
  repo: REPO, number, kind, title, state: "OPEN", author, url: `${URL}/${kind === "pr" ? "pull" : "issues"}/${number}`,
  updatedAt: at(age), body: kind === "pr" ? BODY : ISSUE_BODY, isDraft: false, mergedAt: null, closedAt: null, links: [], ...extra,
});
const pr = (number: number, title: string, author: string, age: number, extra: Partial<ListedPR> = {}): ListedPR => ({
  ...item("pr", number, title, author, age), checks: "SUCCESS", reviewDecision: "REVIEW_REQUIRED", copilot: { verdict: null, pending: false }, inFlight: author === "ada", ...extra,
});
const closes = (number: number): Pick<Item, "links"> => ({ links: [{ repo: REPO, number, kind: "closing" }] });
const merged = (age: number): Partial<Item> => ({ state: "MERGED", mergedAt: at(age) });
const closed = (age: number): Partial<Item> => ({ state: "CLOSED", closedAt: at(age) });

export const ITEMS: RepoItems = {
  repo: REPO,
  url: URL,
  openPRs: [
    pr(219, "feat(scheduler): wake a sleeping worker through a file watcher", "ada", 12 * MINUTE, { reviewDecision: "APPROVED", copilot: { verdict: "green", pending: false }, ...closes(207) }),
    pr(218, "Show a dead job's last error in `lantern ls --wide`", "grace-h", 2 * HOUR, { checks: "PENDING", copilot: { verdict: null, pending: true }, ...closes(212) }),
    pr(216, "refactor(storage): one prepared statement for each query", "linus-b", 5 * HOUR, { checks: "FAILURE", reviewDecision: "CHANGES_REQUESTED", copilot: { verdict: "yellow", pending: false } }),
    pr(215, "chore(deps): bump actions/checkout from 5 to 6", "dependabot", 20 * HOUR),
    pr(210, "Cron schedules: enqueue a job on a calendar rule, with its own time zone and a catch-up policy", "ada", 2 * DAY, { isDraft: true, checks: null, ...closes(188) }),
    pr(205, "docs: a page for operators", "margaret", 6 * DAY, { copilot: { verdict: "blue", pending: false } }),
    pr(198, "Batch enqueue in one transaction", "linus-b", 9 * DAY, { reviewDecision: "APPROVED" }),
  ],
  openIssues: [
    item("issue", 217, "A lane with a dead job never says it is blocked", "margaret", 40 * MINUTE),
    item("issue", 212, "`lantern ls` hides why a job died", "grace-h", 3 * HOUR),
    item("issue", 207, "A stopped worker keeps its lease for 30 seconds", "ada", 8 * HOUR),
    item("issue", 203, "Purge by queue name", "ada", 3 * DAY),
    item("issue", 195, "Windows: the WAL file stays locked after stop()", "satya", 8 * DAY),
    item("issue", 188, "Cron schedules", "ada", 12 * DAY, { links: [{ repo: REPO, number: 217, kind: "sub-issue" }, { repo: REPO, number: 203, kind: "mention" }] }),
    item("issue", 171, "Document what a heartbeat costs", "grace-h", 25 * DAY),
  ],
  closedPRsLast30Days: [
    item("pr", 214, "Give a lease back when its worker stops mid-heartbeat", "ada", 23 * MINUTE, merged(23 * MINUTE)),
    item("pr", 211, "chore(deps): bump typescript from 5.9.2 to 5.9.3", "dependabot", 2 * DAY, merged(2 * DAY)),
    item("pr", 209, "Lease with one statement instead of a transaction", "linus-b", 3 * DAY, merged(3 * DAY)),
    item("pr", 202, "Try a Redis backend", "satya", 11 * DAY, closed(11 * DAY)),
  ],
  closedLast30Days: [
    item("issue", 206, "The bench job fails on every push", "linus-b", 4 * DAY, closed(4 * DAY)),
    item("issue", 199, "Snooze without spending an attempt", "ada", 9 * DAY, closed(9 * DAY)),
  ],
};

const LISTED: readonly Item[] = [...ITEMS.openPRs, ...ITEMS.openIssues, ...ITEMS.closedPRsLast30Days, ...ITEMS.closedLast30Days];

/** Every Item's own page, so `enter` on one opens the app's real Item page with nothing left to fetch. */
export const DETAILS: readonly ItemDetail[] = LISTED.map((each) => {
  const isPR = each.kind === "pr";
  const listed = ITEMS.openPRs.find((open) => open.number === each.number);
  return {
    item: { ...each, bodyHTML: "" },
    headRefName: isPR ? `branch-${each.number}` : null, headRefOid: isPR ? HEAD.oid : null, baseRefName: isPR ? BRANCH : null,
    isCrossRepository: false, viewerDidAuthor: each.author === "ada", copilot: listed?.copilot ?? null, reviewDecision: listed?.reviewDecision ?? null,
    merge: isPR ? { mergeable: "MERGEABLE", status: "CLEAN", viewerCanUpdateBranch: true } : null,
    comments: [{ author: "grace-h", body: "Thanks. I can reproduce this on `v2.7.1`.", bodyHTML: "", createdAt: each.updatedAt, url: `${each.url}#c1`, path: null, line: null, reviewId: null }],
    reviewThreads: [], reviews: [],
    checks: isPR ? [{ name: "check", status: "COMPLETED", conclusion: listed?.checks === "FAILURE" ? "FAILURE" : listed?.checks === "PENDING" ? null : "SUCCESS", url: null }] : [],
    files: isPR ? [...DIFF] : [], commits: isPR ? COMMITS.slice(0, 3).reverse() : [],
  };
});
