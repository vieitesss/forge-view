// What a Repository view says, both front ends' one answer: the message each of its four lists
// shows when it is empty, and the line under the two closed ones that says how far back the cache
// goes. The website renders these as HTML (src/web/repo.ts) and the TUI draws them
// (src/tui/repo-view.ts); neither one decides them.

/** The PRs tab's Open list. */
export const NO_OPEN_PRS = "No open pull requests.";

/** The Issues tab's Open list. */
export const NO_OPEN_ISSUES = "No open issues.";

/** The PRs tab's Closed list: nothing merged or closed inside the window below. */
export const NO_CLOSED_PRS = "No pull requests merged or closed in the last 30 days.";

/** The Issues tab's Closed list: nothing closed inside the window below. */
export const NO_CLOSED_ISSUES = "No issues closed in the last 30 days.";

/** What the closed lists hold, said once under each: the cache keeps no further back. */
export const CLOSED_WINDOW = "Merged or closed in the last 30 days.";
