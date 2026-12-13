# List available recipes.
default:
    @just --list

# Install dependencies, then link `fv` on the PATH to this checkout's src/main.ts.
# BIN_DIR overrides where the link goes: `BIN_DIR=/dir just install`, `just BIN_DIR=/dir install`,
# or `just install BIN_DIR=/dir`.
BIN_DIR := env("BIN_DIR", home_dir() / ".bun/bin")

install dir=(BIN_DIR):
    #!/usr/bin/env bash
    set -euo pipefail
    cd "{{ justfile_directory() }}"
    bun install
    main="{{ justfile_directory() }}/src/main.ts"
    # just reads `BIN_DIR=/dir` after the recipe name as a positional argument, not an override.
    bin_dir="{{ dir }}"
    bin_dir="${bin_dir#BIN_DIR=}"
    bin_dir="${bin_dir%/}"
    mkdir -p "$bin_dir"
    # The first version of this recipe linked `forge-view` instead of `fv`. Drop that leftover,
    # but never a link to another checkout.
    if [[ -L "$bin_dir/forge-view" && "$(readlink "$bin_dir/forge-view")" == "$main" ]]; then
        rm -f "$bin_dir/forge-view"
        echo "removed legacy link $bin_dir/forge-view"
    fi
    ln -sfn "$main" "$bin_dir/fv"
    echo "linked $bin_dir/fv -> $main"
    if [[ ":${PATH}:" != *":$bin_dir:"* ]]; then
        echo "warning: $bin_dir is not on PATH; add it to run fv" >&2
    fi

# Add a repository (owner/name) to the allowlist.
track repo:
    bun src/main.ts track {{repo}}

# Remove a repository (owner/name) from the allowlist.
untrack repo:
    bun src/main.ts untrack {{repo}}

# Print all tracked repositories.
list:
    bun src/main.ts list

# Pin an open issue (owner/name#123, or its GitHub URL).
pin ref:
    bun src/main.ts pin {{ref}}

# Unpin a pinned issue (owner/name#123, or its GitHub URL).
unpin ref:
    bun src/main.ts unpin {{ref}}

# Print home from the cache: every tracked repository, or the named ones. --json prints the sections.
home *args:
    bun src/main.ts home {{args}}

# List a pull request's open notes and its inline GitHub comments: --json, --all.
notes *args:
    bun src/main.ts notes {{args}}

# Answer or resolve a note as an agent: `note reply n12 "text"` or `note resolve n12`.
note *args:
    bun src/main.ts note {{args}}

# Print the skill that teaches an agent to use fv.
skill:
    bun src/main.ts skill

# Run typecheck, lint, and tests.
check:
    bun run check

# Run the TUI in this terminal on a private sandbox store.
sandbox *args:
    bun run sandbox {{args}}
