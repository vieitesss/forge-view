// Every printable ASCII key, in order, for the tests that hold a text box to taking all of them.
// Shared by src/tui/search-screen.test.ts and src/tui/diff-notes.test.ts.

export const PRINTABLE = Array.from({ length: 0x7f - 0x20 }, (_, at) => String.fromCharCode(0x20 + at)).join("");
