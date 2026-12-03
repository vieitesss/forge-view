# List available recipes.
default:
    @just --list

# Install dependencies.
install:
    bun install

# Start the Forge View server.
start:
    bun run start

# Start the Forge View server with the review feedback overlay.
preview:
    bun run start --review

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
