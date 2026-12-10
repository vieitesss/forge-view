// The tab follows its server across restarts: `bun run start` (scripts/watch.ts) restarts the
// server when anything under src/ changes, and every open tab reloads once the new one answers.
// The server names itself with a Boot Id that lasts as long as the process. It is polled rather
// than pushed: an EventSource would hold one of the browser's six connections per origin for the
// life of the page. The poll is the visible tab's own: a tab the owner cannot see reads nothing
// until they come back to it, so a page left open overnight costs the server no requests.

const POLL_MS = 1000;

/** The Boot Id of the server answering now, or null when none answers (it is mid-restart). */
async function bootId(): Promise<string | null> {
  try {
    const response = await fetch("/api/boot", { cache: "no-store" });
    if (!response.ok) return null;
    const body = (await response.json()) as { bootId?: unknown };
    return typeof body.bootId === "string" ? body.bootId : null;
  } catch {
    return null;
  }
}

export interface BootWatch {
  /** Reads the id the server answers with now, or null when nothing answers. */
  read: () => Promise<string | null>;
  /** What an id other than the first one means: this page belongs to a server that is gone. */
  reload: () => void;
  /** Whether the owner cannot see the tab, which reads nothing until they can. */
  hidden: () => boolean;
  /** Waits between reads: a beat while the tab is on screen, the tab itself while it is hidden. */
  wait: () => Promise<void>;
}

/** Reload once a server answering with a different id is up; a read with no answer just waits. */
export async function watchBoot({ read, reload, hidden, wait }: BootWatch): Promise<void> {
  let first: string | null = null;
  for (;;) {
    // A hidden tab asks nothing: the wait it took to get here was for the owner to come back, so
    // the turn after it reads at once rather than a beat later.
    if (!hidden()) {
      const id = await read();
      if (id !== null) {
        if (first === null) first = id;
        else if (id !== first) {
          reload();
          return;
        }
      }
    }
    await wait();
  }
}

/** How the poll waits: a beat while the owner can see the tab, and for them to come back otherwise. */
const pause = (): Promise<void> =>
  document.visibilityState === "hidden"
    ? new Promise<void>((resolve) => document.addEventListener("visibilitychange", () => resolve(), { once: true }))
    : new Promise((resolve) => setTimeout(resolve, POLL_MS));

export function installReload(): void {
  void watchBoot({
    read: bootId,
    reload: () => location.reload(),
    hidden: () => document.visibilityState === "hidden",
    wait: pause,
  });
}
