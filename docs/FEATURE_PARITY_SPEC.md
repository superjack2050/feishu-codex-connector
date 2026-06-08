# Feature Parity Specification

This document specifies the connector features needed to align the Codex-only connector with the core user-facing behavior of `lark-coding-agent-bridge` while keeping this repository's smaller architecture.

## 1. Streaming Run Cards

The bridge must send one run card per Codex turn and update that same card for text, tool calls, usage, terminal state, and stop actions.

Required behavior:

- The initial card is created before or immediately after the Codex run starts.
- Text deltas append to the current output.
- Tool start/end events render as distinct tool blocks.
- Repeated updates are throttled to avoid Feishu/Lark rate limits.
- Terminal events flush immediately.
- The Stop button is signed, scoped to the active run, and replay protected.
- Card rendering must cap per-tool and full-card content to avoid platform size errors.
- The final card must not leave an older `Codex running` card behind.

Acceptance criteria:

- A fast run produces one sent card and subsequent updates patch that card.
- A run with text and tools shows both.
- Stop only affects the matching scope/run.

## 2. Document Comment Runs

The bridge must handle Feishu/Lark cloud document comment mentions as independent Codex sessions.

Required behavior:

- Subscribe to and normalize comment events from the long-connection channel.
- Ignore comment events where the bot was not mentioned.
- Support `doc`, `docx`, `sheet`, and generic file comments first.
- Fetch the comment thread context, including the triggering reply text, quote text when available, and whole-document vs inline-comment flag.
- Use a stable comment-thread scope so every document comment thread has its own Codex thread.
- Run Codex with the same workspace and policy machinery used by IM messages.
- Reply to the same comment thread with plain text.
- Do not ask Codex to call comment APIs itself; the bridge owns comment replies.

Acceptance criteria:

- A normalized comment mention starts a Codex run using a `comment:*` scope.
- The final reply is posted as a plain comment reply.
- The comment scope can resume its previous Codex thread when policy/workspace match.

## 3. Short-Window Message Batching

The bridge must merge messages sent close together in the same scope before creating a Codex turn.

Required behavior:

- Non-command messages enter a per-scope pending queue.
- The queue flushes after a quiet window, defaulting to the profile `preferences.debounceMs`.
- While a scope has an active run, ordinary messages accumulate but do not start a new run.
- When the active run finishes, queued messages wait for a fresh quiet window and then run as a combined prompt.
- Commands bypass the queue.
- Commands that change session/workspace state cancel pending ordinary messages for that scope.

Acceptance criteria:

- Two quick messages in one scope produce one Codex run.
- Messages sent during a run merge into the next run.
- `/cd`, `/ws use`, `/new`, `/reset`, and `/stop` are handled immediately.

## 4. Image And File Attachments

The bridge must download user-sent Feishu/Lark image and file resources into a profile-local media cache and pass accepted attachments to Codex.

Required behavior:

- Normalize resources from incoming SDK messages.
- Download message resources with the message-resource API, not the bot-upload file API.
- Store downloads under `~/.feishu-codex/profiles/<profile>/media`.
- Use content hashes for dedupe and stable local paths.
- Apply attachment policy for max count, total bytes, image bytes, and file bytes.
- Pass accepted image paths to Codex `imagePaths`.
- Describe accepted file paths in the structured prompt so Codex can read them locally.
- Skip or reject unsupported kinds with a user-visible policy note when required.

Acceptance criteria:

- Image messages produce accepted image attachments and run input image paths.
- File messages produce local cached paths in the prompt.
- Rejected required attachments reject the run before Codex starts.

## 5. Interactive Command Cards

The bridge must return clickable cards for high-frequency commands.

Required behavior:

- `/help` returns a card with shortcut buttons for status, workspace list, and new session.
- `/status` returns a card with profile, scope, workspace, session, queue, auth, and permission details plus useful action buttons.
- `/ws list` returns a card showing current workspace and saved aliases.
- Workspace rows include buttons for `ws.use` and `ws.remove`.
- Card action payloads dispatch through the same command router as slash commands.
- Card actions must resolve the correct chat/topic scope and enforce access checks.

Acceptance criteria:

- Clicking `/ws list` "use" switches the workspace for the same scope.
- Clicking `/status` "new session" resets the same scope.
- Unauthorized users cannot execute admin card actions.
