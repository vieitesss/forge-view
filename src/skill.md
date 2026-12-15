---
name: fv
description: Work Forge View Notes on a pull request or a Local branch from the terminal: read them beside the code they cover, answer them, resolve them. Use when the owner asks you to work a pull request's or Local branch's Notes, when a task names a Note id like n12, or when you need Forge View's `fv` commands and what each prints.
---

# Forge View from the terminal

`fv` is the command line of Forge View, the owner's terminal app for GitHub. The screen is the
owner's: `fv` with no command opens it, so name a command every time.

A **Note** is the owner's review of your work: a comment on a range of lines in a Diff, of a pull
request or a Local branch. It lives only in Forge View's store and never reaches GitHub, so `fv` is
the one way to read what the owner made of a change, and to say what you did about it.

## Work a pull request's Notes

1. Read them: `fv notes owner/name#12` prints one block per open Note and per unresolved inline
   GitHub Comment on that pull request, in the Diff's order. `fv notes owner/name@branch` prints a
   Local branch's open Notes from the store, reading no GitHub. Read the whole listing, the blocks
   marked `outdated` included. Done when you can say, for every block whose id starts with `n`, which
   file and lines it covers, its Anchor and what it asks.

2. Check each Note's Anchor. The header shows it after the line range: `head` when the Note was
   written on the pull request's current head, `base` for the old side of the pull request's whole
   Diff, `working tree` for a Local branch, or the first seven characters of an older commit. When a
   Note's Anchor is an older commit than head, the code may have moved or changed under it: compare
   the lines the block shows with the file now, say in your reply what differs, and ask the owner
   before changing code for that Note. Done when every Note whose Anchor is older than head has that
   difference reported.

3. Change the code each Note covers, then answer it: `fv note reply n12 "Retries stop at once."`
   prints `replied n12`. Done when every Note you touched has a reply saying what changed, and a Note
   you judge wrong has a reply saying why, with the evidence.

4. Resolve each Note you have answered: `fv note resolve n12` prints `resolved n12`. Done when no
   Note you replied to is still open.

A `github` block is a GitHub Comment, and Forge View only reads it: `fv note reply github "..."` is
refused with `GitHub Comments are read-only: fv answers Notes only`, and the code behind a GitHub
Comment is GitHub's to answer, on GitHub.

## Reading a block

```
n12 src/claims.ts new 3-4 head
  const c = 4;
  return a;
owner: Does this retry twice?
    The first call retries.
agent: Once.
    Removed the loop's second pass.
```

The header is the id, the file, the side of the diff (`old` or `new`), the line range, the Note's
Anchor, then any of `outdated`, `resolved` and `read-only`, then a GitHub Comment's link. A GitHub
Comment carries no Anchor, so that place is left out. Under the header come the code the block
covers, then its body and the replies under it. A body or a reply opens with `author: ` at the start
of a line — `owner` or `agent` for a Note, a GitHub login for a GitHub Comment (`ghost` when GitHub
gave none) — and each of its later lines is indented four spaces, where a code line carries two. A
blank line inside a body prints as the indent alone, so a line that is empty is where the block
ends, whatever its bodies said.

`fv notes` says `no open comments` when the Subject holds nothing to answer. `--all` adds the
resolved Notes and GitHub Comments, marked `resolved`; `--json` prints the same fields as one object
whose `comments` array holds one entry per block, each Note's `anchor` shown as the header shows it
and `null` for a GitHub Comment. A Local branch's object carries `repo`, `branch` and `comments`,
with no `stale` field because nothing is read from GitHub.

An `outdated` Note is one the Diff moved under: the code under its header is the code it was written
on, as the store kept it, so read the file now before you change anything, then answer the Note as
any other — say what the current code does — and resolve it. An `outdated` GitHub Comment prints no
code, because GitHub holds that code.

## When GitHub cannot be read

A failed read prints a first line, `warning: GitHub could not be reached, so this is the cached pull
request`, then what the store holds. The Notes in it are current: the store's own rows answer them.
Only the GitHub Comments are as last read, so a GitHub Comment added since then is missing: work the
Notes now, and run `fv notes` again later for the Comments.

## The other commands

- `fv list` prints the Tracked Repositories, one `owner/name` per line.
- `fv home` prints Home from the cache, reading no GitHub: a line per Tracked Repository that holds
  something, as `owner/name  (fetched 2h ago)` or `owner/name  (never fetched)`, then a line per
  In-flight PR, Local branch and Pinned Issue. An Item reads `owner/name#123  Open pull request  Title
  2h ago`; a Local branch reads `owner/name@branch  Local branch  #7  folder  2 unpushed
  uncommitted`, with its PR number, Unpushed count and uncommitted marker only when they apply.
  Naming a repository, `fv home owner/name`, narrows it to those, and `--json` prints the sections.
  With nothing on Home it prints `No In-flight PRs or Pinned Issues in any Tracked Repository.`
- `fv help`, `fv -h` and `fv --help` print the usage.
- `fv skill` prints this text.

`fv track`, `fv untrack`, `fv pin` and `fv unpin` change the owner's Allowlist and Pinned Issues, and
that store is the owner's: leave those commands to the owner.

Every command exits 0 when it prints, 1 when it refuses, with the reason on stderr — a repository
outside the Allowlist answers `acme/busy is not a Tracked Repository`, an id the store has not got
answers `n12 is not a Note`, and a reply with no body answers `a reply needs a body` — and 2 for a
word the usage does not name. `fv` reads the owner's store, `~/.forge-view/forge-view.db` unless
`FORGE_VIEW_DB` names another.
