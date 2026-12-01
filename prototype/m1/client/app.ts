// Client entry for every screen. A classic script on purpose: it runs while the page is
// still streaming, so each section can replace its skeleton the moment it arrives.

import { installFontSwitch } from "./font.ts";
import { startHome } from "./home.ts";
import { installHoverCards } from "./hover.ts";
import { installSections } from "./sections.ts";
import { installSidebar } from "./sidebar.ts";

installSections();
installSidebar();
installFontSwitch();
installHoverCards();

/**
 * Home starts once its list exists: this script runs before the shell's content is parsed,
 * because a classic script must execute while the Item and Repo pages are still streaming.
 */
function startHomeWhenReady(): void {
  const list = document.getElementById("inflight");
  if (list) {
    startHome({ list, errors: document.getElementById("home-errors") });
    return;
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", startHomeWhenReady, { once: true });
}

startHomeWhenReady();
