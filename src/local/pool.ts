// Bounded concurrency for Local branch reads: git spawns are cheap but a large Allowlist must not
// flood the machine, and every read still lands in input order.

/** How many local reads a pass runs at once, matching the poller's own worker-pool pacing. */
export const LOCAL_CONCURRENCY = 8;

/** Runs `work` over `items` with at most `limit` in flight, returning results in input order. */
export async function mapPool<T, R>(
  items: readonly T[],
  work: (item: T, index: number) => Promise<R>,
  limit: number = LOCAL_CONCURRENCY,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  let failure: unknown = null;
  const worker = async (): Promise<void> => {
    for (;;) {
      if (failure !== null) return;
      const index = next;
      next += 1;
      if (index >= items.length) return;
      try {
        results[index] = await work(items[index]!, index);
      } catch (error: unknown) {
        failure ??= error;
        return;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  if (failure !== null) throw failure;
  return results;
}
