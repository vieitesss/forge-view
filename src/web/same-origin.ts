// The guard on the app's POST routes: the only writes an outside page must not trigger.
// Requests reach this server over loopback, so a browser page that is not this app names
// another Host, another Origin, or both; a datagram that names neither gets no Origin at all.

/** The names a browser reaches the loopback server by; any port is the same server. */
const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);

const parse = (raw: string): URL | null => {
  try {
    return new URL(raw);
  } catch {
    return null; // `null` (sandboxed iframe, `data:` page) and garbage are both refusals, not 500s
  }
};

/**
 * Is this POST the app's own? The Host must name loopback — a rebinding hostname answers its
 * own Origin and must still be refused — the Origin must be present and name that same Host,
 * scheme and port included (a browser treats `http://` and `https://` as different origins),
 * and `Sec-Fetch-Site`, when the browser sends one, must say `same-origin`.
 */
export function sameOrigin(request: Request): boolean {
  const self = parse(request.url);
  if (!self || !LOOPBACK.has(self.hostname)) return false;
  const fetchSite = request.headers.get("sec-fetch-site");
  if (fetchSite !== null && fetchSite !== "same-origin") return false;
  const origin = request.headers.get("origin");
  if (origin === null) return false;
  return parse(origin)?.origin === self.origin;
}
