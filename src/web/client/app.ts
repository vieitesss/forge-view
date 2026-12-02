// Client entry for every screen. A classic script on purpose: it runs while the page is
// still streaming, so each section can replace its skeleton the moment it arrives.

import { installAgentSessions } from "./agent-session.ts";
import { installAvatarFallback } from "./avatar.ts";
import { installUpdateBranch } from "./branch.ts";
import { mountPageGraph } from "./graph.ts";
import { syncCompactBar } from "./compact.ts";
import { installCopilot } from "./copilot.ts";
import { installDiffView } from "./diff.ts";
import { installHomeKey } from "./home-key.ts";
import { installHoverCards } from "./hover.ts";
import { installImplement } from "./implement.ts";
import { installPopovers } from "./popover.ts";
import { installPrototype } from "./prototype-m2.ts";
import { installSections } from "./sections.ts";
import { installSearch } from "./search.ts";
import { installSidebar } from "./sidebar.ts";
import { installTabs } from "./tabs.ts";

installAvatarFallback();
installSections();
installSidebar();
installSearch();
installHomeKey();
installHoverCards();
installTabs();
installDiffView();
installPopovers();
installCopilot();
installUpdateBranch();
installAgentSessions();
installImplement();
installPrototype(); // PROTOTYPE (M2): the fake Thread's own handlers, inert without ?variant=
// The script runs before the page body: a server-rendered Item page is mounted once it is parsed.
document.addEventListener("DOMContentLoaded", () => {
  mountPageGraph();
  syncCompactBar();
});
