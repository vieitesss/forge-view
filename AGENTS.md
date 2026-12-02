# forge-view

- Domain terms: `GLOSSARY.md`. Decisions and their reasons: `docs/adr/`.
- Gate: `bun run check` (typecheck, `scripts/lint.ts`, tests). The pre-commit hook and CI run it.
- Run the app only through `bun run sandbox [owner/name ...] [--review]`: it prints a private URL
  (OS-picked port, store in `.sandbox/`, server log in `.sandbox/server.log`); `bun run sandbox stop`
  stops it. The server on 127.0.0.1:4747 and `~/.forge-view` are the owner's live instance.
- Tests inject fakes for `gh` and the Clock: copy the setup in `src/web/server.test.ts`.
- Browser checks (screenshots, DOM, console errors): `bun run test:e2e`, with `E2E_REPOS=owner/name`
  for real data (`e2e.config.ts`); read `.claude/skills/e2e/SKILL.md` before writing or running one.
- Review rules beyond the gate: `CODING_STANDARDS.md`.
