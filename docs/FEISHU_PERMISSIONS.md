# Feishu/Lark App Permission Matrix

V1 uses a personal local runtime and the Feishu/Lark long-connection channel. Exact scope names vary between Feishu and Lark tenants, but the app needs the following capability groups enabled before production use.

| Capability | Required for | Notes |
|---|---|---|
| IM message receive | Private, group, and topic input | Required for ordinary Codex tasks and slash commands. |
| IM message send/reply/update | Rich run cards, markdown fallback, status/help replies | Card update permission is needed for streaming run cards. |
| Card callbacks | Stop button and interactive configuration/status cards | Callback payloads are signed and nonce-protected by the bridge. |
| Mention metadata | Group mention policy and `/invite user @name` parsing | Mention-all must not count as a bot trigger. |
| Chat metadata | Group/topic scope resolution and diagnostics | Used to distinguish private, group, and topic contexts. |
| Chat create/member management | `/new group [name]` and `/invite all group` discovery | Requires the app to create group chats and invite the requesting user. |
| File/media download | Image and file attachments | Attachment policy enforces count, size, and MIME limits before Codex sees files. |
| Document comment read/reply | Document comment mention flow | Replies should be plain text by default. |
| Bot info / app owner lookup | Owner/admin access control and `/status` | If owner refresh fails, access must not widen. |
| Optional contact lookup | Human-readable diagnostics and invite resolution | Never required for raw Codex execution. |

Security defaults:

- Owner-only use is the default.
- Groups require a real bot mention by default.
- `bot-only` Feishu/Lark CLI identity is the default.
- `user-default` CLI identity is denied in group chats unless the owner explicitly enables it.
- Codex sandbox permissions are controlled by the profile permissions, regardless of Codex auth mode.
