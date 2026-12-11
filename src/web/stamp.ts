// The Item page's stamps: GitHub sends UTC instants, and pinning the zone keeps a stamp from
// drifting with the reader's.

const dayFmt = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone: "UTC" });
const stampFmt = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short", hourCycle: "h23", timeZone: "UTC" });

/** `May 1, 2026`: the day alone, in UTC. */
export const dayOf = (iso: string): string => {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? "" : dayFmt.format(date);
};

/** `May 2, 2026 at 23:30`: the day and the time, in UTC, 24-hour. */
export const stampOf = (iso: string): string => {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? "" : stampFmt.format(date);
};
