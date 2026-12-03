// Seeds Thread records into a sandbox store so the panel can be looked at without running the agent.
//   bun scripts/try-thread.ts <db> <repo> <number> <empty|open|waiting|failed>
import { openStore } from "../src/store/index.ts";

const [db, repo, number, kind] = process.argv.slice(2);
if (!db || !repo || !number || !kind) {
  console.error("usage: bun scripts/try-thread.ts <db> <repo> <number> <empty|open|waiting|failed>");
  process.exit(1);
}

const at = Date.UTC(2026, 4, 1, 10, 0);
const say = (from: "owner" | "agent", text: string, minutes: number) => ({
  from,
  text,
  at: at + minutes * 60_000,
});

const threads: Record<string, unknown> = {
  empty: {
    repo,
    number: Number(number),
    state: "idle",
    sessionId: null,
    messages: [],
    question: null,
    denials: [],
    error: null,
  },
  open: {
    repo,
    number: Number(number),
    state: "idle",
    sessionId: "session-abc123",
    messages: [
      say("owner", "What does this change add?", 0),
      say(
        "agent",
        "It adds the **Agent Panel** to the Item page.\n\n- the Agent button folds it\n- the composer grows to `8` lines",
        1,
      ),
      say("owner", "Where does the record live?", 2),
      say("agent", "In the store, so a restart keeps it.", 3),
    ],
    question: null,
    denials: [],
    error: null,
  },
  waiting: {
    repo,
    number: Number(number),
    state: "waiting",
    sessionId: "session-abc123",
    messages: [say("owner", "Update the PR body.", 0)],
    question: [
      {
        header: "Body",
        question: "Which body should I publish?",
        multiSelect: false,
        options: [
          { label: "The generated one", description: "Rewrites every section" },
          { label: "Keep the summary", description: "Only the change outline" },
        ],
      },
    ],
    denials: [],
    error: null,
  },
  failed: {
    repo,
    number: Number(number),
    state: "failed",
    sessionId: "session-abc123",
    messages: [say("owner", "Resolve the conflicts.", 0)],
    question: null,
    denials: [
      { id: "d1", tool: "Bash", input: { command: "git push --force" }, message: "Blocked: force-pushing is not allowed." },
    ],
    error: "The run stopped: it could not fetch the base branch.",
  },
};

const record = threads[kind];
if (!record) {
  console.error(`unknown kind: ${kind}`);
  process.exit(1);
}

const store = openStore(db);
console.log(`tracked: ${store.putAgentSession(repo, `thread:${repo.toLowerCase()}:${number}`, record)}`);
store.close();
