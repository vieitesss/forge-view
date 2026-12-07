// The sidebar's right-click menu: one item, Untrack, at the pointer on a Tracked Repository's
// entry. No button and no shortcut opens it, and only those entries take the browser's own menu
// away. A repository with Agent Sessions or Pinned Issues asks first, in a dialog this module
// builds on demand.

/** What the menu is about: the entry it would remove, and the page it would leave. */
interface Entry {
  repo: string;
  link: HTMLAnchorElement;
  /** The owner's group, which goes with its last entry. */
  group: Element | null;
  /** Whether this is the repository the page is about: its page goes with the entry. */
  active: boolean;
}

/** What the route answers: the repository it forgot, or the sentence to ask before it does. */
interface Answer {
  repo?: unknown;
  confirm?: unknown;
}

/** One POST's outcome: the entry is gone, or asking first is what the server wants. */
type Result = { kind: "gone" } | { kind: "question"; say: string };

const FAILED = "Couldn't untrack it, try again";

/** The repository entry a context menu event is on, and null for every other target. */
function entryOf(event: MouseEvent): Entry | null {
  // The keyboard's context menu is the browser's own, and no part of this one.
  if (event.button !== 2) return null;
  const link = (event.target as Element | null)?.closest<HTMLAnchorElement>("a[data-sidebar-repo]") ?? null;
  const repo = link?.dataset["sidebarRepo"];
  if (!link || !repo) return null;
  return { repo, link, group: link.closest(".nav-owner"), active: link.classList.contains("active") };
}

export function installUntrack(): void {
  /** The menu on screen, if any: the page has one at a time. */
  let opened: HTMLElement | null = null;

  const close = (): void => {
    opened?.remove();
    opened = null;
  };

  /** What a 200 leaves: no entry for the repository, and no page of it when it was this page. */
  const forget = ({ link, group, active }: Entry): void => {
    if (active) {
      window.location.href = "/";
      return;
    }
    link.closest("li")?.remove();
    // The owner heading above it has nothing left to head once its last entry goes.
    if (group && group.querySelector("li") === null) group.remove();
  };

  /**
   * One POST, and the three answers it can have: the entry goes, the server asks first, or why not
   * is written where the owner pressed. The button stays disabled while the request is out, so one
   * entry never carries two of them.
   */
  const untrack = async (
    entry: Entry,
    pressed: HTMLButtonElement,
    error: HTMLElement,
    confirmed: boolean,
  ): Promise<Result | null> => {
    pressed.disabled = true;
    error.textContent = "";
    let status = 0;
    let answer: Answer = {};
    try {
      const response = await fetch(`/api/untrack/${entry.repo}${confirmed ? "?confirmed=1" : ""}`, { method: "POST" });
      status = response.status;
      // A 403 or a 405 answers words, not JSON: that throw is the same failure as no answer at all.
      answer = (await response.json()) as Answer;
    } catch {
      status = 0;
    }
    if (status === 200) return { kind: "gone" };
    if (status === 409 && !confirmed && typeof answer.confirm === "string") {
      return { kind: "question", say: answer.confirm };
    }
    pressed.disabled = false;
    error.textContent = FAILED;
    return null;
  };

  /** The menu's one item: the request, then what its answer leaves on the page. */
  async function untrackFromMenu(entry: Entry, item: HTMLButtonElement, error: HTMLElement): Promise<void> {
    const result = await untrack(entry, item, error, false);
    // A failure keeps the menu open, saying why where the owner pressed.
    if (result === null) return;
    close();
    if (result.kind === "gone") forget(entry);
    else question(entry, result.say);
  }

  /** The dialog's answer: the same request, asked again as the server asked it to be. */
  async function askAgain(
    entry: Entry,
    dialog: HTMLDialogElement,
    yes: HTMLButtonElement,
    error: HTMLElement,
  ): Promise<void> {
    const result = await untrack(entry, yes, error, true);
    // A failure keeps the dialog open, saying why beside the button that sent it.
    if (result?.kind !== "gone") return;
    dialog.close();
    forget(entry);
  }

  /**
   * The question a repository with Agent Sessions or Pinned Issues is asked: the sentence the
   * server sent, and the two answers to it. Cancel holds the focus, so the destructive one is never
   * the default.
   */
  function question(entry: Entry, say: string): void {
    const dialog = document.createElement("dialog");
    dialog.className = "confirm-modal";
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");

    const title = document.createElement("h2");
    title.className = "confirm-title";
    title.id = "untrack-title";
    title.textContent = `Untrack ${entry.repo}?`;
    dialog.setAttribute("aria-labelledby", title.id);

    const sentence = document.createElement("p");
    sentence.className = "confirm-say";
    sentence.id = "untrack-say";
    sentence.textContent = say;
    dialog.setAttribute("aria-describedby", sentence.id);

    const error = document.createElement("p");
    error.className = "confirm-error";
    error.setAttribute("role", "status");

    const actions = document.createElement("div");
    actions.className = "confirm-actions";
    const yes = document.createElement("button");
    yes.type = "button";
    yes.className = "branch-update";
    yes.textContent = "Untrack";
    const no = document.createElement("button");
    no.type = "button";
    no.className = "branch-update";
    no.textContent = "Cancel";
    yes.addEventListener("click", () => void askAgain(entry, dialog, yes, error));
    no.addEventListener("click", () => dialog.close());
    actions.append(yes, no);

    // Closed is done: Escape, Cancel and a second answer all take the dialog out of the page.
    dialog.addEventListener("close", () => dialog.remove());
    dialog.append(title, sentence, error, actions);
    document.body.append(dialog);
    dialog.showModal();
    no.focus();
  }

  /**
   * One item at the pointer, with the line a failure is written on. The entry is held by the
   * listener the item carries, so the menu never has to be read back out of the page.
   */
  function menu(entry: Entry, x: number, y: number): void {
    close();
    const element = document.createElement("div");
    element.className = "repo-menu";
    element.style.left = `${x}px`;
    element.style.top = `${y}px`;
    const item = document.createElement("button");
    item.type = "button";
    item.textContent = "Untrack";
    const error = document.createElement("p");
    error.className = "repo-menu-error";
    error.setAttribute("role", "status");
    item.addEventListener("click", () => void untrackFromMenu(entry, item, error));
    element.append(item, error);
    document.body.append(element);
    opened = element;
  }

  document.addEventListener("contextmenu", (event) => {
    const entry = entryOf(event);
    if (!entry) {
      // Not ours: the browser's menu is the one that opens, and this one has nothing to say.
      close();
      return;
    }
    event.preventDefault();
    menu(entry, event.clientX, event.clientY);
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") close();
  });
  // A click anywhere the menu is not takes it away; the item's own click is inside it.
  document.addEventListener("click", (event) => {
    if (opened && !opened.contains(event.target as Node | null)) close();
  });
  // Scrolling does not bubble: the listener catches the rail's own scroll, not just the page's.
  document.addEventListener("scroll", close, true);
  window.addEventListener("blur", close);
}
