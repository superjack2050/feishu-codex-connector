# Command Completion Plan

## Phase 1: Spec and command surface

- Add this spec and keep command naming aligned with the current workspace/session model.
- Update `/help` to show implemented commands only.

## Phase 2: Service and process management

- Replace the file-only service adapter with platform adapters.
- Add process registry pruning and kill support.
- Add CLI `ps`, `kill`, and `doctor`.
- Wire `/exit` and `/reconnect` to runtime lifecycle hooks.

## Phase 3: Secure command cards

- Sign command-card buttons with the existing callback auth.
- Verify command tokens before routing card actions.
- Keep typed slash commands unaffected.

## Phase 4: Command completion

- Add `/config` card and `/config show`.
- Add per-scope `/timeout`.
- Add `/resume` and `/resume use <nonce>`.
- Add `/new group [name]`.
- Add `/ws add <name> <path>`.
- Harden `/invite` and `/remove` validation.

## Phase 5: Diagnostics and docs

- Expand `/doctor` and CLI doctor output.
- Add document-comment and attachment E2E checklists.

## Phase 6: Tests and review

- Add unit tests for command routing, callback signing, service status, registry pruning, config submit, resume, and group creation.
- Run `pnpm ci:local`.
- Review command semantics and fix regressions before final handoff.
