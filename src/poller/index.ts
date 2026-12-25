// Keeps the cache fresh from GitHub: the schedule and its change probe, the on-open Item
// refresh and the rate-limit back-off all live here. No server and no UI.

export {
  BACKOFF_WITHOUT_RESET_MS,
  ITEM_FRESH_MS,
  LOCAL_POLL_EVERY_MS,
  OPEN_LOCAL_REFRESH_EVERY_MS,
  POLL_EVERY_MS,
  PROBE_EVERY_MS,
  createPoller,
  localRepoSnapshot,
  type DefaultBranchCheck,
  type LocalCloneRead,
  type LocalRepoSnapshot,
  type LocalRepoStatus,
  type OpenLocalBranch,
  type Poller,
  type PollerDeps,
  type PollerStatus,
  type RepoStatus,
} from "./poller.ts";
