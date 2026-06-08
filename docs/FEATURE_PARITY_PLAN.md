# Feature Parity Implementation Plan

This plan implements the behavior specified in `FEATURE_PARITY_SPEC.md` while preserving the existing profile, policy, session, and Codex runner architecture.

## Phase 1. Runtime Queue And Debounce

Tasks:

- Add a per-scope pending queue with quiet-window flushing.
- Route commands immediately before pending ordinary text.
- Cancel pending ordinary text for `/new`, `/reset`, `/cd`, `/ws use`, and `/stop`.
- Block ordinary pending flushes while a scope has an active run and release them after terminal run events.

Tests:

- Two quick messages in the same scope produce one runner call.
- A message received during an active run becomes the next combined run.
- State-changing commands bypass and clear pending messages.

## Phase 2. Interactive Command Cards

Tasks:

- Add card renderers for `/help`, `/status`, and `/ws list`.
- Dispatch card button callbacks through the command router.
- Include scope and command payloads in card action values.
- Keep command access checks in one place.

Tests:

- `/help`, `/status`, and `/ws list` return card replies.
- Clicking a `ws.use` card action changes the workspace for the same scope.
- Unauthorized admin actions are denied.

## Phase 3. Streaming Run Card Rendering

Tasks:

- Keep one run card per Codex turn and update it in place.
- Improve text, tool, usage, and final-state rendering.
- Add size caps for body text, tool input/output, and tool count.
- Keep signed stop callbacks scoped to the current run.

Tests:

- Text and tool events render in the same card.
- Final events flush immediately.
- Stop callback remains scoped and replay protected.

## Phase 4. Attachments

Tasks:

- Normalize Feishu/Lark message resources into `BridgeResource`.
- Download resources through the message-resource API.
- Store media in the profile-local cache with content-hash dedupe.
- Apply attachment policy before starting Codex.
- Pass accepted image paths to Codex and accepted file paths in prompt metadata.

Tests:

- Image resources become accepted image attachments.
- File resources become accepted file attachments in the prompt.
- Required rejected resources stop the run before Codex starts.

## Phase 5. Document Comments

Tasks:

- Subscribe to comment events from the long-connection channel.
- Normalize bot-mentioned comments into `BridgeMessage` with `comment:*` scopes.
- Fetch comment context when available.
- Run Codex through the same runtime and reply with plain comment text.

Tests:

- A comment event starts a run in an independent comment scope.
- Comment replies use `mode: "comment"`.
- Comment scope session continuity uses the existing session store.

## Phase 6. Review, Local CI, Real Feishu Test

Tasks:

- Run focused tests after each phase.
- Run `pnpm ci:local`.
- Self-review the diff for regressions, missing access checks, and brittle Feishu payloads.
- Test the real `qrtest` profile over long connection with `/help`, `/status`, `/ws list`, a quick-message merge, and a normal Codex reply.

Exit criteria:

- All automated tests pass.
- Typecheck and build pass.
- Real long-connection IM test passes without polling fallback.
