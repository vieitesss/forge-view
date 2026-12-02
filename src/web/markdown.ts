// Item bodies arrive as the HTML GitHub rendered and sanitised for them. One thing Forge View
// changes: GitHub writes Item references as absolute github.com URLs, and its own Items are
// local pages.

/** GitHub writes Item references as absolute github.com URLs; Forge View Items are local. */
const ITEM_URL = /href="https?:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/(?:issues|pull)\/(\d+)"/g;

/** Points the Item links in GitHub's rendered HTML at local pages, with a hover card's hook. */
export const localLinks = (rendered: string): string =>
  rendered.replace(
    ITEM_URL,
    (_match, owner: string, name: string, number: string) =>
      `href="/item/${owner}/${name}/${number}" data-gh-item="${owner}/${name}#${number}"`,
  );
