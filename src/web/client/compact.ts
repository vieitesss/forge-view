// The Item header's compact line: it appears only once the full #item-title has scrolled out
// of view, so the page never shows the title twice. An Item page can arrive mid-stream and
// replace the skeleton's, so the observer is installed again for whatever title is on screen.

/** The one observer the client keeps: the title it watched is gone once a section replaces it. */
let observer: IntersectionObserver | null = null;

/** Points the compact line at the page's current title, or at nothing on a page without one. */
export function syncCompactBar(): void {
  observer?.disconnect();
  observer = null;
  delete document.documentElement.dataset["compact"];
  const title = document.getElementById("item-title");
  if (title === null) return;
  // Without an observer nothing can leave the viewport unseen: the full header simply stays.
  if (typeof IntersectionObserver === "undefined") return;
  observer = new IntersectionObserver((entries) => {
    const entry = entries[0];
    if (entry === undefined) return;
    if (entry.isIntersecting) delete document.documentElement.dataset["compact"];
    else document.documentElement.dataset["compact"] = "1";
  });
  observer.observe(title);
}
