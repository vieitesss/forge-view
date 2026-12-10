// Client entry for every screen. A classic script on purpose: it runs while the page is
// still streaming, so each section can replace its skeleton the moment it arrives.

import { installAgentPanel } from "./agent-panel.ts";
import { installAvatarFallback } from "./avatar.ts";
import { installUpdateBranch } from "./branch.ts";
import { mountPageGraph } from "./graph.ts";
import { syncCompactBar } from "./compact.ts";
import { installCopilot } from "./copilot.ts";
import { installCopyLink } from "./copy-link.ts";
import { installDiffView } from "./diff.ts";
import { installHomeKey } from "./home-key.ts";
import { installHoverCards } from "./hover.ts";
import { installPin } from "./pin.ts";
import { installThread } from "./thread.ts";
import { installPopovers } from "./popover.ts";
import { installReload } from "./reload.ts";
import { fillAbandonedSections, installSections } from "./sections.ts";
import { installSearch } from "./search.ts";
import { installSidebar } from "./sidebar.ts";
import { installTabs } from "./tabs.ts";
import { installTrack } from "./track.ts";
import { installUntrack } from "./untrack.ts";

installAvatarFallback();
installSections();
installSidebar();
installSearch();
installTrack();
installUntrack();
installHomeKey();
installCopyLink();
installHoverCards();
installTabs();
installDiffView();
installPopovers();
installCopilot();
installUpdateBranch();
installPin();
installAgentPanel();
installThread();
installReload();
// The script runs before the page body: a server-rendered Item page is mounted once it is parsed.
document.addEventListener("DOMContentLoaded", () => {
  mountPageGraph();
  syncCompactBar();
});
// The stream ends the document: a skeleton still waiting now is one no section is coming for.
document.addEventListener("DOMContentLoaded", fillAbandonedSections);
