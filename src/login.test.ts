import { expect, test } from "bun:test";

import { createLogin } from "./login.ts";

test("the login shows once any later attempt succeeds, after an earlier one failed", async () => {
  let attempts = 0;
  const login = createLogin(async () => {
    attempts += 1;
    if (attempts === 1) throw new Error("gh: not logged in");
    return "octocat";
  });

  // The startup reading fails; the website has no login to show yet.
  await login.ask().catch(() => {});
  expect(login.current()).toBeNull();

  // The poller's next attempt is the same login, so the website picks its success up.
  await login.ask();
  expect(login.current()).toBe("octocat");
});

test("one attempt is in flight at a time, and a failed one is asked for again", async () => {
  let attempts = 0;
  let settle: (answer: string | Error) => void = () => {};
  const login = createLogin(
    () =>
      new Promise<string>((resolve, reject) => {
        attempts += 1;
        settle = (answer) => (answer instanceof Error ? reject(answer) : resolve(answer));
      }),
  );

  const first = login.ask();
  expect(login.ask()).toBe(first);
  expect(attempts).toBe(1);
  settle(new Error("gh: not logged in"));
  await first.catch(() => {});

  const retry = login.ask();
  expect(attempts).toBe(2);
  settle("octocat");
  await retry;
  expect(login.current()).toBe("octocat");
});
