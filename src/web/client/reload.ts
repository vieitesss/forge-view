// The tab follows its server across restarts: `bun run start` (scripts/watch.ts) restarts the
// server when anything under src/ changes, and every open tab reloads once the new one answers.
// The server names itself with a Boot Id that lasts as long as the process. It is polled rather
// than pushed: an EventSource would hold one of the browser's six connections per origin for the
// life of the page.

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
  /** Waits between reads. */
  wait: () => Promise<void>;
}

/** Reload once a server answering with a different id is up; a read with no answer just waits. */
export async function watchBoot({ read, reload, wait }: BootWatch): Promise<void> {
  let first: string | null = null;
  for (;;) {
    const id = await read();
    if (id !== null) {
      if (first === null) first = id;
      else if (id !== first) {
        reload();
        return;
      }
    }
    await wait();
  }
}

export function installReload(): void {
  void watchBoot({
    read: bootId,
    reload: () => location.reload(),
    wait: () => new Promise((resolve) => setTimeout(resolve, POLL_MS)),
  });
}
