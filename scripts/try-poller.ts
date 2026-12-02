// One real read-only polling cycle: a throwaway database tracking one repository, refreshed
// through the machine's `gh` login, then the status the UI would read. Never writes to
// GitHub and never touches the owner's ~/.forge-view. Run it with `bun run try-poller`.

import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createPoller } from "../src/poller/index.ts";
import { openStore } from "../src/store/index.ts";

const REPO = "prefapp/daggerverse";

const path = join(tmpdir(), "forge-view-poller-try.db");
rmSync(path, { force: true });
const store = openStore(path);
store.track(REPO);

const poller = createPoller({ store });
const started = performance.now();
await poller.refreshRepo(REPO);
const elapsed = Math.round(performance.now() - started);

const cached = store.getRepo(REPO)?.value;
console.log(
  JSON.stringify(
    {
      repo: REPO,
      elapsedMs: elapsed,
      status: poller.status(),
      cached: {
        openPRs: cached?.openPRs.length ?? 0,
        openIssues: cached?.openIssues.length ?? 0,
        closedPRsLast30Days: cached?.closedPRsLast30Days.length ?? 0,
        closedLast30Days: cached?.closedLast30Days.length ?? 0,
      },
    },
    null,
    2,
  ),
);

store.close();
