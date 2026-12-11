// The Item page's stamps: GitHub sends UTC instants, and pinning the zone keeps a stamp from
// drifting with the reader's.
//
// The date and the time are formatted apart and joined here, because the words Intl puts between
// them are ICU data, not code: "May 2, 2026 at 23:30" on one ICU build, "May 2, 2026, 23:30" on
// another. A fixed joiner keeps the stamp reading the same on every machine.

const dayFmt = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone: "UTC" });
const timeFmt = new Intl.DateTimeFormat("en-US", { timeStyle: "short", hourCycle: "h23", timeZone: "UTC" });

/** The one joiner this page uses, whatever ICU the server runs on. */
const BETWEEN = " at ";

/** A timestamp Intl cannot read leaves its slot empty rather than failing the whole page. */
const read = (iso: string): Date | null => {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? null : date;
};

/** `May 1, 2026`: the day alone, in UTC. */
export const dayOf = (iso: string): string => {
  const date = read(iso);
  return date ? dayFmt.format(date) : "";
};

/** `May 2, 2026 at 23:30`: the day and the time, in UTC, 24-hour. */
export const stampOf = (iso: string): string => {
  const date = read(iso);
  return date ? `${dayFmt.format(date)}${BETWEEN}${timeFmt.format(date)}` : "";
};
