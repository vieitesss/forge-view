# forge-view

- Domain terms: `GLOSSARY.md`. Decisions and their reasons: `docs/adr/`.
- Gate: `bun run check` (typecheck, `scripts/lint.ts`, jscpd, tests). The pre-commit hook and CI run it.
- Run tests as `bun run test [files]`, not bare `bun test`: it kills a run stuck past 180s.
  A full run waits for one already going in any worktree; named files start at once.
  Throwaway probe tests go in `.verify/probes/` (gitignored, outside the suite, resolves `tui` and
  `src/`): `bun run test ./.verify/probes/x.test.ts`.
- Run the app only through `bun run sandbox [owner/name ...]`, which runs the TUI in this terminal on
  the store in `.sandbox/`; `owner/name` is a real GitHub repository. `~/.forge-view` is the owner's
  live store.
- Tests import item fixtures from `src/fixtures.ts` and inject fakes for `gh` and the Clock: copy
  the setup in `src/tui/search-screen.test.ts`.
- Driving the app as proof (private instances, TUI snaps): `.claude/skills/verify-forge-view/SKILL.md`;
  start a session with `bun run fvv selftest`.
- Debug comments (finding, reading, reproducing, resolving): `.claude/skills/debug-comments/SKILL.md`.
- Review rules beyond the gate: `CODING_STANDARDS.md`.

## Commits

The owner reviews every commit by hand, one at a time. Shape each one for that reader:

- One meaning per commit, which the subject states. Leave unrelated changes out, even small ones.
- Small enough to read in one sitting: aim under about 200 changed lines of hand-written code.
  Snapshots and fixtures do not count. Split bigger work into steps that each still pass
  `bun run check`.
- A refactor that keeps behaviour goes in its own commit, before the change that needs it. A move
  or rename goes in its own commit with no edits inside the moved code.
- A test goes in the same commit as the code it proves.
- A mechanical change over many files (a rename, a codemod) may be larger if it is the only thing
  in the commit and its subject names it.
