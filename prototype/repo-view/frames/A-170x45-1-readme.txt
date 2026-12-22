Home › acme/lantern                                                                                                                        main @ d13402c · fetched 1s ago
 1 README    2 Files    3 History    4 PRs · open · 7    5 Issues · open · 7
┏ README.md ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┓
┃Lantern                                                                                                                                                                 ┃
┃                                                                                                                                                                        ┃
┃A small, durable job queue for Bun and SQLite. Lantern keeps every job in one file, runs handlers in the process that enqueued them, and never needs a broker.          ┃
┃                                                                                                                                                                        ┃
┃│ Status: used in production by two teams. The storage format is stable since v2.0; the scheduler API may still change before v3.                                       ┃
┃                                                                                                                                                                        ┃
┃• Install                                                                                                                                                               ┃
┃• Quick start                                                                                                                                                           ┃
┃• How a job runs                                                                                                                                                        ┃
┃• Configuration                                                                                                                                                         ┃
┃• Command line                                                                                                                                                          ┃
┃• Contributing                                                                                                                                                          ┃
┃                                                                                                                                                                        ┃
┃Install                                                                                                                                                                 ┃
┃                                                                                                                                                                        ┃
┃  bun add @acme/lantern                                                                                                                                                 ┃
┃                                                                                                                                                                        ┃
┃Lantern needs Bun 1.3 or later. It has no runtime dependencies.                                                                                                         ┃
┃                                                                                                                                                                        ┃
┃Quick start                                                                                                                                                             ┃
┃                                                                                                                                                                        ┃
┃Create a queue, register a handler, and enqueue work:                                                                                                                   ┃
┃                                                                                                                                                                        ┃
┃  import { createQueue } from "@acme/lantern";                                                                                                                          ┃
┃                                                                                                                                                                        ┃
┃  const queue = createQueue({ path: "./jobs.db", concurrency: 4 });                                                                                                     ┃
┃                                                                                                                                                                        ┃
┃  queue.handle("email.send", async (job, { signal, heartbeat }) => {                                                                                                    ┃
┃    const { to, template } = job.payload;                                                                                                                               ┃
┃    await heartbeat();                                                                                                                                                  ┃
┃    await mailer.send({ to, html: await render(template, job.payload), idempotencyKey: job.id }, { signal });                                                           ┃
┃  });                                                                                                                                                                   ┃
┃                                                                                                                                                                        ┃
┃  await queue.enqueue("email.send", { to: "ada@example.com", template: "welcome" }, { delay: "5m", attempts: 8 });                                                      ┃
┃  await queue.start();                                                                                                                                                  ┃
┃                                                                                                                                                                        ┃
┃The queue drains on SIGTERM: running jobs get signal aborted after drainTimeout, and whatever has not finished goes back to ready.                                      ┃
┃                                                                                                                                                                        ┃
┃How a job runs                                                                                                                                                          ┃
┗━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━ ↓ 80 more lines ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┛
─────────────────────────────────────────────── PROTO  D Page and tabs  A Flat tabs  B Code and Items  C Overview  v next ────────────────────────────────────────────────
1-5 tabs · j k scroll · d u page · gg G ends · w wrap · o y link · R reload · / search · ? help · q back
