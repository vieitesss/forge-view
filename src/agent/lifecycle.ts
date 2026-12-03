// One Agent Session's lifecycle, written once: the key its record lives under, the runs this
// process is driving, the write only the driving run may make, the sweep at startup, the fold over
// the runner's events and the scratch directory a run works in. A kind of Agent Session supplies
// only what its records look like and what a run of it does to one, so two kinds cannot drift apart
// the way the same fixes once had to be worked out twice. No route and no UI.

import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { Clock } from "../clock.ts";
import { foldRepo } from "../repo-id.ts";
import type { Store } from "../store/index.ts";
import type { AgentEvent, AgentRunner, DeniedAction } from "./runner.ts";
import { recordDenial } from "./runner.ts";

/**
 * What every kind of Agent Session's record carries, whichever module keeps it: the Item it is
 * about, the SDK session id a later run resumes, and the tool calls the run refused.
 */
export interface AgentRecord {
  /** `owner/name` of the Item's repository, as GitHub wrote it. */
  repo: string;
  number: number;
  /** For `claude --resume <id>`; null until the run reports it. */
  sessionId: string | null;
  /** The tool calls the run refused, in the order they were refused. */
  denials: DeniedAction[];
}

/** How a run ended: the one line it produced, or why it failed. */
export type RunOutcome = { result: string } | { error: string };

/** What `dismiss` did, for the route: 204, 404 and 409. */
export type Dismissal = "dismissed" | "none" | "running";

/**
 * Where a kind's name sits in the key that holds its record: an Agent Session's own keys end in
 * their kind (`acme/widgets:42:pr-body`), a Thread's begin with theirs (`thread:acme/widgets:42`).
 * The layouts are this module's; a kind only says which one it lives in.
 */
export type KeySpace = "suffix" | "prefix";

/**
 * One kind of Agent Session record. Everything two kinds would otherwise write twice — the key
 * layout, the in-flight registry, the write only the driving run may make, the startup sweep, the
 * event fold and the scratch directory — is this module's; a kind says what its records look like
 * and what a run of it does to one.
 */
export interface RecordKind<T extends AgentRecord> {
  /** The kind's name: every key it owns carries it, and no other kind's key does. */
  name: string;
  /** Which of the module's key layouts it lives under. */
  space: KeySpace;
  /** Whether a record read from disk is one this server wrote; a row it refuses is dropped. */
  valid(record: unknown): record is T;
  /** The record a run starts from, before its first event; `at` is the Clock's time. */
  create(repo: string, number: number, at: number): T;
  /** Whether the record is still going: only then does it take the run's events, be swept, or be the run `start` hands back. */
  running(record: T): boolean;
  /** Repairs a record still going at startup: the process that drove it is gone, so it never ends. */
  stopped(record: T, at: number): void;
  /** Ends the record on the event that finished the run. */
  end(record: T, outcome: RunOutcome, at: number): void;
  /** What a run that ends with no result at all reports. */
  unfinished: string;
}

export interface RecordLifecycle<T extends AgentRecord> {
  /** Starts a run of `prompt` for the Item, or returns the one already going for it. */
  start(input: { repo: string; number: number; prompt: string }): T;
  /** The Item's record: the run this process is driving, else the one on disk; null when there is none. */
  get(repo: string, number: number): T | null;
  /** Forgets a finished record, in memory and on disk; a running one is refused. */
  dismiss(repo: string, number: number): Dismissal;
}

export interface RecordLifecycleDeps<T extends AgentRecord> {
  /** The kind of record this lifecycle drives; it answers for that kind's keys alone. */
  kind: RecordKind<T>;
  runner: AgentRunner;
  clock: Clock;
  /** Where each record is kept between reloads and restarts. */
  store: Store;
  /** Runs once per run when it finishes, so the caller can refresh the Item. */
  onFinish?: (record: T) => void;
}

/** The prefix of every scratch directory a run works in: one empty directory per run, thrown away with the process. */
const SCRATCH = "forge-view-agent-";

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export function createRecordLifecycle<T extends AgentRecord>({
  kind,
  runner,
  clock,
  store,
  onFinish,
}: RecordLifecycleDeps<T>): RecordLifecycle<T> {
  // The kind's name and a repository name both refuse `:`, so one key never reads as another kind's.
  const keyOf = (repo: string, number: number): string =>
    kind.space === "prefix" ? `${kind.name}:${foldRepo(repo)}:${number}` : `${foldRepo(repo)}:${number}:${kind.name}`;

  /** Whether a key is one this kind answers for: a scan names its own keys, so it never judges another kind's record. */
  const owns = (key: string): boolean =>
    kind.space === "prefix" ? key.startsWith(`${kind.name}:`) : key.endsWith(`:${kind.name}`);

  // Only what the store cannot hold: the runs this process is driving. A finished record is read
  // from the store, so the one place that removes a repository's records — untrack — is also the
  // one place that forgets its records, and no copy here can outlive it.
  const inFlight = new Map<string, T>();

  /** Whether the Allowlist still holds the record's repository, as the store's own writes check. */
  const tracked = (repo: string): boolean => store.trackedRepositories().includes(foldRepo(repo));

  /**
   * Writes the record, while this run is still the one driving it and the record is still there. A
   * run overtaken by a newer one or by a dismissal writes nothing; neither does one whose repository
   * was untracked since it began, so a re-track starts clean.
   */
  const save = (record: T): void => {
    const key = keyOf(record.repo, record.number);
    if (inFlight.get(key) !== record) return;
    store.updateAgentSession(record.repo, key, record);
  };

  // Nothing is running yet, so a record still going belongs to a server that stopped. Its kind says
  // so, and it is never rerun; what it saved is still there to resume by hand.
  for (const saved of store.agentSessions<T>(owns, kind.valid)) {
    if (!kind.running(saved)) continue;
    kind.stopped(saved, clock());
    store.putAgentSession(saved.repo, keyOf(saved.repo, saved.number), saved);
  }

  /** Ends the run: the kind's own words for it, then the one record on disk it leaves behind. */
  const finish = (record: T, outcome: RunOutcome): void => {
    kind.end(record, outcome, clock());
    const key = keyOf(record.repo, record.number);
    // The record on disk is the only copy once a run ends; an overtaken run leaves the newer one,
    // and one dismissed while it ran leaves none.
    if (inFlight.get(key) !== record) return;
    save(record);
    inFlight.delete(key);
  };

  /** What the run reported becomes the record, step by step: an id or a denial, then the end. */
  const foldEvent = (record: T, event: AgentEvent): void => {
    if (event.type === "session-id") {
      record.sessionId = event.id;
    } else if (event.type === "denied") {
      recordDenial(record.denials, event.denial);
    } else if (event.type === "result") {
      finish(record, { result: event.text });
    } else if (event.type === "error") {
      finish(record, { error: event.message });
    }
  };

  /** The fold over the runner's events, until the record stops going. */
  const run = async (record: T, prompt: string): Promise<void> => {
    try {
      const cwd = mkdtempSync(join(tmpdir(), SCRATCH));
      for await (const event of runner.run(prompt, { cwd })) {
        foldEvent(record, event);
        if (!kind.running(record)) break;
        // Each step is saved too, so a run cut off by a restart still resumes by its id.
        save(record);
      }
      // A run that stops without saying how it ended has no result: it failed, and says so.
      if (kind.running(record)) finish(record, { error: kind.unfinished });
    } catch (error) {
      finish(record, { error: messageOf(error) });
    }
    onFinish?.(record);
  };

  return {
    start(input) {
      const key = keyOf(input.repo, input.number);
      const current = inFlight.get(key);
      if (current !== undefined && kind.running(current)) return current;
      const record = kind.create(input.repo, input.number, clock());
      inFlight.set(key, record);
      // The one write that creates the record: on disk before the first event, so a restart can
      // mark it instead of losing it. Every write after it updates that record.
      store.putAgentSession(input.repo, key, record);
      void run(record, input.prompt);
      return record;
    },
    get(repo, number) {
      const driving = inFlight.get(keyOf(repo, number));
      // A run in flight has no other copy; one whose repository left the Allowlist is not served,
      // as the store keeps no record of it either.
      if (driving !== undefined) return tracked(repo) ? driving : null;
      return store.agentSession<T>(keyOf(repo, number), kind.valid);
    },
    dismiss(repo, number) {
      const key = keyOf(repo, number);
      // A run still going has an agent process behind it: dismissing it would hide a live run.
      if (inFlight.has(key)) return "running";
      if (store.agentSession<T>(key, kind.valid) === null) return "none";
      store.deleteAgentSession(key);
      return "dismissed";
    },
  };
}
