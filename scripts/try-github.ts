// One-off proof that the layer works against real GitHub, through the machine's `gh` login.
// Not used by the app: run it with `bun run try`.

import { fetchItem, fetchRepo, viewer } from "../src/github/index.ts";

const repo = "prefapp/daggerverse";
const number = 465;

const elapsed = async <T>(run: () => Promise<T>): Promise<[T, number]> => {
  const started = performance.now();
  const value = await run();
  return [value, Math.round(performance.now() - started)];
};

const [owner, viewerMs] = await elapsed(() => viewer());
console.log(`viewer: ${owner} (${viewerMs} ms)`);

const [items, repoMs] = await elapsed(() => fetchRepo(repo, owner));
console.log(`fetchRepo ${items.repo} (${repoMs} ms)`);
console.log(`  open PRs:      ${items.openPRs.length} (in-flight: ${items.openPRs.filter((pr) => pr.inFlight).length})`);
console.log(`  open issues:   ${items.openIssues.length}`);
console.log(`  closed PR 30d: ${items.closedPRsLast30Days.length}`);
console.log(`  closed 30d:    ${items.closedLast30Days.length}`);
for (const pr of items.openPRs.filter((candidate) => candidate.inFlight)) {
  console.log(`  in-flight:     #${pr.number} ${pr.title}`);
}

const [detail, itemMs] = await elapsed(() => fetchItem(repo, "pr", number));
console.log(`fetchItem ${detail.item.repo}#${detail.item.number} (${itemMs} ms)`);
console.log(`  title:   ${detail.item.title}`);
console.log(`  body:    ${detail.item.body.length} chars, ${detail.item.links.length} Links`);
for (const link of detail.item.links) {
  console.log(`  ${link.closing ? "closes" : "relates to"} ${link.repo}#${link.number}`);
}
console.log(`  comments: ${detail.comments.length}, threads: ${detail.reviewThreads.length}`);
console.log(`  checks:   ${detail.checks.length}, files: ${detail.files.length}`);
