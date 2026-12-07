// One Agent Session's lifecycle, written once: the key its record lives under, the runs this
// process is driving, the write only the driving run may make, the sweep at startup, the fold over
// the runner's events and the scratch directory a run works in. A kind of Agent Session supplies
// only what its records look like and what a run of it does to one, so two kinds cannot drift apart
// the way the same fixes once had to be worked out twice. No route and no UI.

import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { Clock } from "../clock.ts";
import { foldRepo, parseRepo } from "../repo-id.ts";
import type { Store } from "../store/index.ts";
import type { ActivityAction, AgentAnswers, ActivityEntry, AgentEvent, AgentQuestion, AgentRunner } from "./runner.ts";

/**
 * What every kind of Agent Session's record carries, whichever module keeps it: the Item it is
 * about, the SDK session id a later run resumes, and what the run did.
 */
export interface AgentRecord {
  /** `owner/name` of the Item's repository, as GitHub wrote it. */
  repo: string;
  number: number;
  /** For `claude --resume <id>`; null until the run reports it. */
  sessionId: string | null;
  /** What the run did during its turns, oldest first (docs/adr/0005). */
  activity: ActivityEntry[];
}

/**
 * How a run ended: the one line it produced, why it failed, or nothing at all — the stream stopped
 * without saying, and the kind says what its own record makes of that.
 */
export type RunOutcome =
  | { type: "result"; text: string }
  | { type: "error"; message: string }
  | { type: "unfinished" };

/** What `dismiss` did, for the route: 204, 404 and 409. */
export type Dismissal = "dismissed" | "none" | "running";

/** What `stop` did, for the route: 204, or 409 when no run is in flight. */
export type StopRun = "stopped" | "none";

/**
 * Why a run the owner stopped ended. The record ends on it at once, and the stream that drove it
 * says nothing more to that record (docs/adr/0005).
 */
export const STOPPED_BY_OWNER = "You stopped this run.";

/**
 * Where a kind's name sits in the key that holds its record: an Agent Session's own keys end in
 * their kind (`acme/widgets:42:pr-body`), a Thread's begin with theirs (`thread:acme/widgets:42`).
 * The layouts are this module's; a kind only says which one it lives in.
 */
export type KeySpace = "suffix" | "prefix";

/** What a run of a kind is told beyond its prompt: the session it continues. */
export interface TurnOptions {
  /** The SDK session to continue, so a Thread keeps its history across turns. */
  resume?: string;
}

/** Whether a stored value is a time this app wrote: the tests and the kinds both ask. */
export const isTime = (value: unknown): boolean => typeof value === "number" && Number.isFinite(value);

/** Whether a stored value is text this app wrote. */
const isText = (value: unknown): boolean => typeof value === "string";

/** Whether a stored value is text or the `null` this app writes where GitHub has nothing. */
export const isTextOrNull = (value: unknown): boolean => value === null || isText(value);

/**
 * A record as the store may hold it: one written before Activity existed carries no list for it, and
 * reads as a run that recorded none.
 */
type StoredAgentRecord = Omit<AgentRecord, "activity"> & { activity?: ActivityEntry[] };

/**
 * Whether a record read from disk carries the fields every kind of Agent Session keeps: the Item it
 * is about, the SDK session a later run resumes, and what the run did. A kind judges only what it
 * adds to these, so no kind checks them twice.
 */
export const isAgentRecord = (record: unknown): record is StoredAgentRecord => {
  if (typeof record !== "object" || record === null) return false;
  const agent = record as Partial<AgentRecord>;
  return (
    typeof agent.repo === "string" &&
    parseRepo(agent.repo) !== null &&
    typeof agent.number === "number" &&
    Number.isSafeInteger(agent.number) &&
    agent.number > 0 &&
    isTextOrNull(agent.sessionId) &&
    (agent.activity === undefined || Array.isArray(agent.activity))
  );
};

/**
 * One kind of Agent Session record. Everything two kinds would otherwise write twice — the key
 * layout, the in-flight registry, the write only the driving run may make, the startup sweep, the
 * event fold, the scratch directory and the resolver an open question waits on — is this module's;
 * a kind says what its records look like and what a run of it does to one.
 */
export interface RecordKind<T extends AgentRecord> {
  /** The kind's name: every key it owns carries it, and no other kind's key does. */
  name: string;
  /** Which of the module's key layouts it lives under. */
  space: KeySpace;
  /** Whether a record read from disk is one this server wrote, beyond the fields every kind keeps; a row it refuses is dropped. */
  valid(record: unknown): record is T;
  /**
   * The record a run starts from, before its first event; `at` is the Clock's time. Absent for a
   * kind whose caller always makes the record, as a Thread does with the one it keeps.
   */
  create?(repo: string, number: number, at: number): T;
  /** What this turn is, from the record it runs; absent for a kind whose every run starts afresh. */
  turn?(record: T): TurnOptions;
  /** How a run of this kind stops to put a question to the owner; absent for a kind whose runs never ask. */
  questions?: {
    /** The record now waits on the question, and the run waits with it. */
    asked(record: T, questions: AgentQuestion[]): void;
    /** The owner answered: the record is going again, and the run carries on with what they chose. */
    answered(record: T): void;
  };
  /** Whether the record is still going: only then does it take the run's events, be swept, or be the run `start` hands back. */
  running(record: T): boolean;
  /** Repairs a record still going at startup: the process that drove it is gone, so it never ends. */
  stopped(record: T, at: number): void;
  /** Ends the record on how the run ended. */
  end(record: T, outcome: RunOutcome, at: number): void;
}

export interface RecordLifecycle<T extends AgentRecord> {
  /**
   * Starts a run of `prompt` for the Item, or returns the one already going for it. `record` is
   * this turn's record when the kind's caller has made it — a Thread continues the record it keeps
   * — and the record the kind makes for such a run when it has not.
   */
  start(input: { repo: string; number: number; prompt: string; record?: T }): T;
  /** The Item's record: the run this process is driving, else the one on disk; null when there is none. */
  get(repo: string, number: number): T | null;
  /** Forgets a finished record, in memory and on disk; a running one is refused. */
  dismiss(repo: string, number: number): Dismissal;
  /**
   * Stops the run going for the Item: the run is aborted and its record ends at once, keeping what
   * the run had done. `none` when no run is in flight, whatever the record on disk says.
   */
  stop(repo: string, number: number): StopRun;
  /**
   * Stops every run this process is driving for the repository, on every Item: what untracking it
   * does before it forgets them, with the same ending `stop` gives one.
   */
  stopRepo(repo: string): void;
  /**
   * How many of this kind's saved records the store holds for the repository: what untracking it
   * would forget that GitHub cannot give back.
   */
  countRepo(repo: string): number;
  /** Puts the owner's answers to the question the run waits on, and carries the run on with them; false when no question is open. */
  answer(repo: string, number: number, answers: AgentAnswers): boolean;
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

/** One run this process is driving, the resolver its open question waits on, and how to abort it. */
interface Driving<T extends AgentRecord> {
  record: T;
  answer: ((answers: AgentAnswers) => void) | null;
  /** Aborts the run where it stands, through the signal the runner was handed. */
  controller: AbortController;
}

/** The prefix of every scratch directory a run works in: one empty directory per run, thrown away with the process. */
const SCRATCH = "forge-view-agent-";

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/**
 * Marks the call auto mode refused, on the Activity entry that call already has; a refusal the
 * stream names before its call is recorded alone, and filled when its call arrives (recordActivity).
 * A refusal reported twice — the event carries the reason, the result only the input — keeps the
 * reason it was first given.
 */
const markBlocked = (activity: ActivityEntry[], refusal: Extract<AgentEvent, { type: "blocked" }>, at: number): void => {
  for (const entry of activity) {
    if (entry.kind !== "tool" || entry.id !== refusal.id) continue;
    entry.blocked ??= refusal.message;
    return;
  }
  activity.push({
    kind: "tool",
    id: refusal.id,
    tool: refusal.tool,
    target: null,
    edit: null,
    blocked: refusal.message,
    parent: null,
    at,
  });
};

/**
 * Records one Activity entry. One call is one entry whichever the stream names first: an entry for a
 * call already held — the placeholder a refusal appended — is filled in place and keeps its refusal.
 */
const recordActivity = (activity: ActivityEntry[], entry: ActivityAction, at: number): void => {
  if (entry.kind === "tool") {
    for (const held of activity) {
      if (held.kind !== "tool" || held.id !== entry.id) continue;
      held.tool = entry.tool;
      held.target = entry.target;
      held.edit = entry.edit;
      held.parent = entry.parent;
      return;
    }
  }
  activity.push({ ...entry, at });
};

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

  // Only what the store cannot hold: the runs this process is driving, and the resolver the open
  // question of each one waits on. A finished record is read from the store, so the one place that
  // removes a repository's records — untrack — is also the one place that forgets its records, so
  // no copy here can outlive it.
  const inFlight = new Map<string, Driving<T>>();

  /** Whether the Allowlist still holds the record's repository, as the store's own writes check. */
  const tracked = (repo: string): boolean => store.trackedRepositories().includes(foldRepo(repo));

  /** The record under a key this kind owns, when it is one this server wrote; a shape it never wrote is dropped, so it never comes back. */
  const accept = (key: string, record: unknown): T | null => {
    if (!isAgentRecord(record) || !kind.valid(record)) {
      store.deleteAgentSession(key);
      return null;
    }
    // A record written before Activity existed carries no list: it recorded none, and starts one now.
    record.activity ??= [];
    return record;
  };

  /** The record on disk under `key`, or null when there is none or it is not one this server wrote. */
  const stored = (key: string): T | null => {
    const record = store.agentSession(key);
    return record === null ? null : accept(key, record);
  };

  /**
   * Writes the record, while this run is still the one driving it and the record is still there. A
   * run overtaken by a newer one or by a dismissal writes nothing; neither does one whose repository
   * was untracked since it began, so a re-track starts clean.
   */
  const save = (record: T): void => {
    const key = keyOf(record.repo, record.number);
    if (inFlight.get(key)?.record !== record) return;
    store.updateAgentSession(record.repo, key, record);
  };

  // Nothing is running yet, so a record still going belongs to a server that stopped. Its kind says
  // so, and it is never rerun; what it saved is still there to resume by hand.
  for (const row of store.agentSessions()) {
    // A scan answers only for the keys it names: another kind's record is not its to judge.
    if (!owns(row.key)) continue;
    const saved = accept(row.key, row.value);
    if (saved === null || !kind.running(saved)) continue;
    kind.stopped(saved, clock());
    store.putAgentSession(saved.repo, keyOf(saved.repo, saved.number), saved);
  }

  /** Ends the run: the kind's own words for it, then the one record on disk it leaves behind. */
  const finish = (record: T, outcome: RunOutcome): void => {
    kind.end(record, outcome, clock());
    const key = keyOf(record.repo, record.number);
    // The record on disk is the only copy once a run ends; an overtaken run leaves the newer one,
    // and one dismissed while it ran leaves none.
    if (inFlight.get(key)?.record !== record) return;
    save(record);
    inFlight.delete(key);
  };

  /**
   * Ends one run where it stands: its record ends before the stream does, with what the run had
   * done kept, and the question it was waiting on closes with it.
   */
  const stopDriving = (entry: Driving<T>): void => {
    const resolve = entry.answer;
    entry.answer = null;
    finish(entry.record, { type: "error", message: STOPPED_BY_OWNER });
    entry.controller.abort();
    // The run carries on with nothing to answer, rather than waiting on a question no one can see.
    resolve?.({});
  };

  /** What the run reported becomes the record, step by step: an id, what it did, then the end. */
  const foldEvent = (record: T, event: AgentEvent): void => {
    if (event.type === "session-id") {
      record.sessionId = event.id;
    } else if (event.type === "activity") {
      recordActivity(record.activity, event.entry, clock());
    } else if (event.type === "blocked") {
      markBlocked(record.activity, event, clock());
    } else if (event.type === "result") {
      finish(record, { type: "result", text: event.text });
    } else {
      finish(record, { type: "error", message: event.message });
    }
  };

  /** The fold over the runner's events, until the record stops going. */
  const run = async (entry: Driving<T>, prompt: string): Promise<void> => {
    const record = entry.record;
    const questions = kind.questions;
    try {
      const cwd = mkdtempSync(join(tmpdir(), SCRATCH));
      // A kind whose runs never ask is handed no one to ask, as a one-shot run has none. The
      // question otherwise stops the turn where it is: the run waits on this promise until the
      // owner answers it, and then continues with what they chose. A turn has one question open at
      // a time; a second one, from a tool the model ran in parallel, is answered with nothing
      // rather than left waiting on an answer the record has nowhere to show.
      const ask =
        questions === undefined
          ? {}
          : {
              ask: (asked: AgentQuestion[]): Promise<AgentAnswers> => {
                if (entry.answer !== null) return Promise.resolve({});
                return new Promise<AgentAnswers>((resolve) => {
                  entry.answer = resolve;
                  questions.asked(record, asked);
                  save(record);
                });
              },
            };
      const turn = kind.turn?.(record) ?? {};
      for await (const event of runner.run(prompt, { cwd, ...turn, ...ask, signal: entry.controller.signal })) {
        // A run the owner stopped takes nothing more from the stream: what it still yields changes
        // nothing and saves nothing.
        if (!kind.running(record)) break;
        foldEvent(record, event);
        if (!kind.running(record)) break;
        // Each step is saved too, so a run cut off by a restart still resumes by its id.
        save(record);
      }
      // A run that stops without saying how it ended has no result, and the kind says what its own
      // record makes of that.
      if (kind.running(record)) finish(record, { type: "unfinished" });
    } catch (error) {
      // A run that fails after it already ended — the abort a stop caused is one — is no second end.
      if (kind.running(record)) finish(record, { type: "error", message: messageOf(error) });
    }
    onFinish?.(record);
  };

  return {
    start(input) {
      const key = keyOf(input.repo, input.number);
      const driving = inFlight.get(key);
      if (driving !== undefined && kind.running(driving.record)) return driving.record;
      // A kind whose caller always makes the record has no `create`: a run started with neither is
      // a caller's bug, and there is no record to guess at.
      const record = input.record ?? kind.create?.(input.repo, input.number, clock());
      if (record === undefined) throw new Error(`a run of ${kind.name} was started with no record, and ${kind.name} has no create`);
      const entry: Driving<T> = { record, answer: null, controller: new AbortController() };
      inFlight.set(key, entry);
      // The one write that opens the turn: the record on disk before the first event, so a restart
      // can mark it instead of losing it. A record the Item already has is replaced where it is, so
      // a turn never resurrects a row an untrack removed.
      if (stored(key) === null) store.putAgentSession(input.repo, key, record);
      else store.updateAgentSession(input.repo, key, record);
      void run(entry, input.prompt);
      return record;
    },
    get(repo, number) {
      const key = keyOf(repo, number);
      const driving = inFlight.get(key);
      // A run in flight has no other copy; one whose repository left the Allowlist is not served,
      // as the store keeps no record of it either.
      if (driving !== undefined) return tracked(repo) ? driving.record : null;
      return stored(key);
    },
    dismiss(repo, number) {
      const key = keyOf(repo, number);
      // A run still going has an agent process behind it: dismissing it would hide a live run.
      if (inFlight.has(key)) return "running";
      if (stored(key) === null) return "none";
      store.deleteAgentSession(key);
      return "dismissed";
    },
    stop(repo, number) {
      const entry = inFlight.get(keyOf(repo, number));
      if (entry === undefined) return "none";
      stopDriving(entry);
      return "stopped";
    },
    stopRepo(repo) {
      const target = foldRepo(repo);
      // Every Item's run, of this kind, that belongs to the repository: another repository's runs
      // are none of an untrack's business.
      for (const entry of [...inFlight.values()]) {
        if (foldRepo(entry.record.repo) === target) stopDriving(entry);
      }
    },
    countRepo(repo) {
      const target = foldRepo(repo);
      let count = 0;
      for (const row of store.agentSessions()) {
        // A scan answers only for the keys it names, and only for records it would read.
        if (!owns(row.key) || !isAgentRecord(row.value) || !kind.valid(row.value)) continue;
        if (foldRepo(row.value.repo) === target) count++;
      }
      return count;
    },
    answer(repo, number, answers) {
      const entry = inFlight.get(keyOf(repo, number));
      const resolve = entry?.answer;
      if (entry === undefined || resolve === undefined || resolve === null) return false;
      entry.answer = null;
      // The record is going again before the run carries on, so an answer is never lost to a restart.
      kind.questions?.answered(entry.record);
      save(entry.record);
      resolve(answers);
      return true;
    },
  };
}
