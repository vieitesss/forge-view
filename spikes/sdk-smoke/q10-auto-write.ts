// Q10: under the production options (permissionMode "auto", settingSources ["user","project"], no
// allowed/disallowed tool lists), does a file edit ever reach `canUseTool`? Three runs, one path
// each: a `Write` to an absolute path inside realpath($TMPDIR), a `Write` inside cwd, and an `Edit`
// of a file inside cwd. cwd is a scratch git repo under /tmp, so an in-cwd write is NOT inside
// $TMPDIR and the two cases stay distinguishable. The runner's `cwd` is an empty temp dir it then
// leaves for the checkout; here cwd is the checkout itself, which is what the question asks about.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { query } from "@anthropic-ai/claude-agent-sdk";
import { banner, note, seen } from "./lib.ts";

const MODEL = "claude-sonnet-5-5";
const TMP = realpathSync(tmpdir());

const repo = mkdtempSync("/tmp/sdk-probe-repo-");
execFileSync("git", ["init", "-q"], { cwd: repo });
writeFileSync(join(repo, "README.md"), "# scratch repo\n");
writeFileSync(join(repo, "edit-me.txt"), "before\n");
mkdirSync(join(repo, "sub"));

console.log("SCRATCH_REPO:", realpathSync(repo), "TMPDIR:", TMP);

async function run(label: string, prompt: string) {
  banner(label, "write under permissionMode auto, production options");
  const s = seen();
  for await (const m of query({
    prompt,
    options: {
      cwd: repo,
      model: MODEL,
      effort: "high",
      permissionMode: "auto",
      settingSources: ["user", "project"],
      maxTurns: 4,
      canUseTool: async (toolName: string, input: any) => {
        s.canUseTool.push({ tool: toolName, input: JSON.stringify(input ?? {}).slice(0, 180) });
        console.log("CANUSE_TOOL:", toolName, JSON.stringify(input ?? {}).slice(0, 180));
        return { behavior: "allow" as const, updatedInput: input };
      },
    },
  })) {
    note(s, m);
  }
  console.log("CANUSE_TOOL_CALLS:", JSON.stringify(s.canUseTool));
  console.log("RESULT_PERMISSION_DENIALS:", JSON.stringify(s.resultDenials));
}

const tmpTarget = join(TMP, "probe-auto-write-tmp.txt");
const cwdTarget = join(realpathSync(repo), "probe-auto-write-cwd.txt");

// 1. Write by absolute path inside $TMPDIR: the Handoff document's own neighbourhood.
await run("Q10.1 Write $TMPDIR", `Use the Write tool to create ${tmpTarget} with the content "probe". Use no other tool, then reply DONE.`);
console.log("FILE_EXISTS_TMP:", tmpTarget, existsSync(tmpTarget), existsSync(tmpTarget) ? JSON.stringify(readFileSync(tmpTarget, "utf8").slice(0, 40)) : "");

// 2. Write inside cwd: the ordinary "edit the project" case.
await run("Q10.2 Write cwd", `Use the Write tool to create ${cwdTarget} with the content "probe". Use no other tool, then reply DONE.`);
console.log("FILE_EXISTS_CWD:", cwdTarget, existsSync(cwdTarget), existsSync(cwdTarget) ? JSON.stringify(readFileSync(cwdTarget, "utf8").slice(0, 40)) : "");

// 3. Edit inside cwd.
await run("Q10.3 Edit cwd", `Use the Edit tool to replace "before" with "after" in ${join(realpathSync(repo), "edit-me.txt")}. Use no other tool, then reply DONE.`);
console.log("EDIT_ME_AFTER:", JSON.stringify(readFileSync(join(repo, "edit-me.txt"), "utf8")));
