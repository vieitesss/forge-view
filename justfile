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

# Start the Forge View server.
start:
    bun run start

# Stop whatever listens on $PORT (default 4747), then start the server with the review feedback overlay.
preview:
    #!/usr/bin/env bash
    set -euo pipefail
    port="${PORT:-4747}"
    pids=$(lsof -ti "tcp:$port" -sTCP:LISTEN || true)
    if [ -n "$pids" ]; then
        kill $pids
        while lsof -ti "tcp:$port" -sTCP:LISTEN >/dev/null; do sleep 0.1; done
    fi
    exec bun run start --review

# Add a repository (owner/name) to the allowlist.
track repo:
    bun src/main.ts track {{repo}}

# Remove a repository (owner/name) from the allowlist.
untrack repo:
    bun src/main.ts untrack {{repo}}

# Print all tracked repositories.
list:
    bun src/main.ts list

# Run typecheck, lint, and tests.
check:
    bun run check

# Manage a private sandbox instance.
sandbox *args:
    bun run sandbox {{args}}
