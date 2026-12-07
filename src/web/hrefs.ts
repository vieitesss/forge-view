// Forge View's own page URLs: the one place the server's markup and the client's navigation read
// them from, so a page's address is written once.

export const itemHref = (repo: string, number: number): string => `/item/${repo}/${number}`;
export const repoHref = (repo: string): string => `/repo/${repo}`;
