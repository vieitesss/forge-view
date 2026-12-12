// What a key wrote through the store or asked GitHub for lands after the key: one macrotask, which
// is enough for the promises queued behind it. Shared by the TUI tests.

export const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));
