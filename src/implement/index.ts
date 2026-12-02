// The Implementation layer: the owner's manager, opened in Rex from an Item's page. No route and
// no UI here: the server owns the POST and the page owns the verb.

export {
  directoryFor,
  implementationFor,
  openImplementation,
  rexRunner,
  sessionLabel,
  windowLabel,
  type Implementation,
  type RexResult,
  type RexRunner,
} from "./rex.ts";
