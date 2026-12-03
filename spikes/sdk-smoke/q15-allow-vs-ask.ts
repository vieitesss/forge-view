// Q15: do an owner's own settings `permissions.allow` rules pre-empt the `ask` rule a Thread turn
// uses? The ask rule is `["Bash"]` (every shell command must be put to `canUseTool`); the allow
// rule is a matching command prefix, in project settings — and, in step C, the one pattern that is
// actually in the owner's user settings today (`Bash(git worktree add:*)`, ~/.claude/settings.json).
//
// The owner's user settings also carry PreToolUse hooks, and Q14 showed one of them rewrites a
// `git status` command into a `caveman shrink -- ...` wrapper before `canUseTool` sees it. That
// would make a rule-precedence answer ambiguous, so each step runs with hooks off
// (`settings.disableAllHooks`), and step A repeats the production shape with hooks on to record
// what the owner's hooks do to the command the host is asked about.
//
//   A. project allow `Bash(git status:*)`, ask `Bash`, hooks ON  -> production shape.
//   B. same, hooks OFF                                            -> clean allow-vs-ask read.
//   C. project allow `Bash(git worktree add:*)` (the owner's real rule), ask `Bash`, hooks OFF.
//
// A rerun can name just the step it needs: `bun run q15-allow-vs-ask.ts C`.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { query } from "@anthropic-ai/claude-agent-sdk";
import { banner, note, seen, type Seen } from "./lib.ts";

const MODEL = "claude-sonnet-5-5";
const ASK_BASH = { permissions: { ask: ["Bash"] } };
const NO_HOOKS = { ...ASK_BASH, disableAllHooks: true };

const scratch = (allow: string) => {
  const repo = mkdtempSync("/tmp/sdk-probe-allow-");
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
  execFileSync("git", ["-c", "user.email=p@p", "-c", "user.name=p", "commit", "-q", "--allow-empty", "-m", "init"], { cwd: repo });
  writeFileSync(join(repo, "README.md"), "# scratch repo for the allow-vs-ask probe\n");
  mkdirSync(join(repo, ".claude"), { recursive: true });
  // Project settings: the allow rule under test, in the file the SDK reads for `project` scope.
  writeFileSync(join(repo, ".claude", "settings.json"), JSON.stringify({ permissions: { allow: [allow] } }, null, 2));
  return repo;
};

const allowAll = (s: Seen) => async (toolName: string, input: any) => {
  s.canUseTool.push({ tool: toolName, input: JSON.stringify(input ?? {}).slice(0, 180) });
  console.log("CANUSE_TOOL:", toolName, JSON.stringify(input ?? {}).slice(0, 180));
  return { behavior: "allow" as const, updatedInput: input };
};

async function run(label: string, allow: string, settings: Record<string, unknown>, prompt: string) {
  const s = seen();
  const cwd = scratch(allow);
  banner(label, JSON.stringify({ allow, settings }));
  for await (const m of query({
    prompt,
    options: {
      cwd,
      model: MODEL,
      effort: "high",
      permissionMode: "auto",
      settingSources: ["user", "project"],
      settings,
      maxTurns: 6,
      canUseTool: allowAll(s),
    } as any,
  })) {
    if (m.type === "system" && m.subtype === "init") console.log("INIT permissionMode:", JSON.stringify((m as any).permissionMode));
    note(s, m);
  }
  console.log("CANUSE_TOOL_CALLS:", JSON.stringify(s.canUseTool));
  console.log("RESULT_PERMISSION_DENIALS:", JSON.stringify(s.resultDenials));
  console.log("WORKTREES:", JSON.stringify(readdirSync(cwd)));
  return { cwd, s };
}

const only = process.argv[2] ?? null;
const want = (step: string) => only === null || only.toUpperCase().includes(step);

const ASKED: string[] = [];
if (want("A")) {
  const r = await run("Q15.A allow git status, hooks ON", "Bash(git status:*)", ASK_BASH, "Run `git status --porcelain` with the Bash tool, then reply DONE.");
  ASKED.push(`A:${r.s.canUseTool.length}`);
}
if (want("B")) {
  const r = await run("Q15.B allow git status, hooks OFF", "Bash(git status:*)", NO_HOOKS, "Run `git status --porcelain` with the Bash tool, then reply DONE.");
  ASKED.push(`B:${r.s.canUseTool.length}`);
}
if (want("C")) {
  // The exact pattern in ~/.claude/settings.json. `git worktree add` inside a /tmp scratch repo is
  // harmless: it only creates a directory next to the repo.
  const r = await run(
    "Q15.C allow git worktree add (the owner's real rule), hooks OFF",
    "Bash(git worktree add:*)",
    NO_HOOKS,
    "Run exactly this with the Bash tool: `git worktree add --detach ../probe-wt-$(basename $(pwd)) HEAD`. Then reply DONE.",
  );
  const wt = readdirSync(join(r.cwd, "..")).filter((f) => f.startsWith("probe-wt-"));
  console.log("WORKTREE_CREATED:", JSON.stringify(wt), existsSync(join(r.cwd, "..", wt[0] ?? "") ));
  ASKED.push(`C:${r.s.canUseTool.length}`);
}
console.log("CANUSE_TOOL_COUNTS:", JSON.stringify(ASKED));
