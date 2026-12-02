// The Item header's compact line: it appears only once the whole head above the tabs has scrolled
// away, so the tabs are already pinned where it will sit and the page never shows the title twice.
// An Item page can arrive mid-stream and replace the skeleton's, so the observer is installed
// again for whatever head is on screen.

/** The one observer the client keeps: the head it watched is gone once a section replaces it. */
let observer: IntersectionObserver | null = null;

/** Points the compact line at the page's current head, or at nothing on a page without one. */
export function syncCompactBar(): void {
  observer?.disconnect();
  observer = null;
  delete document.documentElement.dataset["compact"];
  const head = document.querySelector(".item-head");
  if (head === null) return;
  // Without an observer nothing can leave the viewport unseen: the full header simply stays.
  if (typeof IntersectionObserver === "undefined") return;
  observer = new IntersectionObserver((entries) => {
    const entry = entries[0];
    if (entry === undefined) return;
    if (entry.isIntersecting) delete document.documentElement.dataset["compact"];
    else document.documentElement.dataset["compact"] = "1";
  });
  observer.observe(head);
}
