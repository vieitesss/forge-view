// Blood's grammar, which Shiki does not ship. `blood.tmLanguage.json` and its `LICENSE` are unedited
// copies from `editors/textmate/` in https://github.com/anomalyco/blood: to update, copy them again.

import type { LanguageRegistration } from "shiki/core";

import grammar from "./blood.tmLanguage.json";

/** The grammar under the name `highlight.ts` asks for it by: the file's own is capitalised. */
export default { ...grammar, name: "blood" } as unknown as LanguageRegistration;
