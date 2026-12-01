// Hardcoded for the prototype; the real build reads the Allowlist from configuration.

export const TRACKED_REPOS = [
  "firestartr-pro/firestartr",
  "prefapp/features",
  "prefapp/claims",
  "prefapp/daggerverse",
  "prefapp/tfm",
  "prefapp/skills",
  "prefapp/action-docs-publisher",
] as const;

/** GitHub "merged/closed in the last 30 days" window on the repo page. */
export const RECENT_DAYS = 30;
