// The one clock. Store, GitHub layer, poller and web server all read time through a Clock,
// so a test hands every module the same fake instead of mixing it with the real time.

/** Milliseconds since the epoch. */
export type Clock = () => number;

export const systemClock: Clock = () => Date.now();
