// Browser checks against a private Forge View: the runner starts `bun src/main.ts` on a free
// port with a fresh store under .e2e/, so a run never touches the owner's server on
// 127.0.0.1:4747 or ~/.forge-view. E2E_REPOS (comma-separated owner/name) are tracked first,
// which makes the app fetch them from GitHub through `gh`.
//
//   bun run test:e2e                          Home with no Tracked Repositories
//   E2E_REPOS=owner/name bun run test:e2e     Home and friends with real data

import { spawnSync } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { defineConfig, defineService } from 'e2e';
import { web } from '@e2e-dev/web';

const store = defineService({
  async *start() {
    const dir = join(import.meta.dirname, '.e2e', 'store');
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    const db = join(dir, 'forge-view.db');
    const repos = (process.env.E2E_REPOS ?? '').split(',').map((repo) => repo.trim()).filter(Boolean);
    for (const repo of repos) {
      const result = spawnSync('bun', ['src/main.ts', 'track', repo], {
        env: { ...process.env, FORGE_VIEW_DB: db },
        encoding: 'utf8',
      });
      if (result.status !== 0) throw new Error(`track ${repo} failed: ${result.stderr}`);
    }
    yield { db, repos };
  },
});

export default defineConfig({
  tests: 'test/e2e/**/*.e2e.ts',
  services: { store },
  targets: [{
    engine: web(),
    app: {
      url: 'http://127.0.0.1:0',
      command: {
        executable: 'bun',
        args: ['src/main.ts'],
        env: ({ services }) => ({ PORT: '{port}', FORGE_VIEW_DB: services.store.db }),
        log: '.e2e/logs/app.log',
      },
    },
  }],
});
