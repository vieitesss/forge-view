// How far `d` and `u` move in every pane of the terminal: half of what the pane shows, and never
// nothing. A pane whose units take more than a row — an Item is two — says so, and still pages
// half of it. Home, the Preview and the Diff all page this way, so it lives here.

/** How many units one `d` or `u` moves through in a pane `rows` tall whose units take `rowsEach`. */
export const pageOf = (rows: number, rowsEach = 1): number => Math.max(1, Math.floor(rows / (2 * rowsEach)));
