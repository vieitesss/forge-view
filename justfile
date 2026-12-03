# List available recipes.
default:
    @just --list

# Install dependencies.
install:
    bun install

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
