// The store's settings for a test that needs no store: a map, with the two methods a screen reads and
// writes its remembered choices through.

/** Settings that start as `initial`, their `values` open to the test; `wrote` hears every write. */
export const settingsOf = (initial: Record<string, string> = {}, wrote: (key: string, value: string) => void = () => {}) => {
  const values = new Map(Object.entries(initial));
  return {
    values,
    setting: (key: string): string | null => values.get(key) ?? null,
    putSetting: (key: string, value: string): void => {
      values.set(key, value);
      wrote(key, value);
    },
  };
};
