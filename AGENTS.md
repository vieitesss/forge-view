# forge-view

- Domain terms: `GLOSSARY.md`. Decisions and their reasons: `docs/adr/`.
- Gate: `bun run check` (typecheck, `scripts/lint.ts`, jscpd, tests). The pre-commit hook and CI run it.
- Run tests as `bun run test [files]`, not bare `bun test`: it kills a run stuck past 120s.
  Throwaway probe tests go in `.verify/probes/` (gitignored, outside the suite, resolves `tui` and
  `src/`): `bun run test ./.verify/probes/x.test.ts`.
- Run the app only through `bun run sandbox [owner/name ...] [--review]`, which prints a private URL
  (OS-picked port, server log in `.sandbox/server.log`), or `bun run sandbox tui [owner/name ...]`,
  which runs the TUI in this terminal. Both use the store in `.sandbox/`; `owner/name` is a real
  GitHub repository. `bun run sandbox stop` stops the server. The server on 127.0.0.1:4747 and
  `~/.forge-view` are the owner's live instance.
- Tests inject fakes for `gh` and the Clock: copy the setup in `src/web/server.test.ts`.
- Browser checks (screenshots, DOM, console errors): `bun run test:e2e`, with `E2E_REPOS=owner/name`
  for real data (`e2e.config.ts`); read `.claude/skills/e2e/SKILL.md` before writing or running one.
- Driving the app as proof (private instances, screenshots, TUI snaps): `.claude/skills/verify-forge-view/SKILL.md`;
  start a session with `bun run fvv selftest`.
- Review rules beyond the gate: `CODING_STANDARDS.md`.
