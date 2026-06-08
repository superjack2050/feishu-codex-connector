# Command Completion Spec

## Decisions

- `workspace` means a local working directory.
- `session` means a Codex thread for a Feishu/Lark scope in a workspace under a compatible policy.
- Do not add a `project` concept.
- Do not force one group to bind permanently to one workspace.
- Do not add Codex project import in this milestone.
- Use `/new group [name]` for new Feishu/Lark group creation.

## CLI Commands

### Service lifecycle

`feishu-codex start|stop|restart|status|unregister --profile <name>` must manage a real OS service where supported:

- macOS: launchd user agent.
- Linux: systemd user unit.
- Windows: Task Scheduler.

`status` must report whether the service definition exists and whether the service is currently running.

### Process management

`feishu-codex ps` must list registered runtime processes after pruning dead PIDs.

`feishu-codex kill <id|pid>` must send SIGTERM to a registered process, or a numeric PID when it is registered.

## Chat Commands

### Sessions

- `/new` and `/reset` clear the current scope session and stop any active run.
- `/resume` lists recent compatible sessions for the current scope and workspace.
- `/resume use <nonce>` restores the selected session when the nonce is valid.

### Group creation

- `/new group [name]` creates a new Feishu/Lark group chat through the bot account.
- The new group inherits the source scope workspace when one is configured.
- The bridge sends a welcome message in the new group and an acknowledgement in the source chat.

### Workspaces

- `/cd <path>` switches the current scope to an absolute workspace path.
- `/ws save <name>` saves the current scope workspace as an alias.
- `/ws add <name> <path>` saves a specific absolute path as an alias.
- `/ws use <name>` switches to a saved alias.
- `/ws remove <name>` removes a saved alias.

### Configuration

- `/config` returns an interactive configuration card.
- `/config show` returns a read-only configuration summary.
- `/config submit` applies a card form submission after admin re-authorization.

### Timeout

- `/timeout <minutes|off|default>` changes the current scope idle timeout.
- Global default timeout belongs in `/config`.
- `/new` clears the current scope override by clearing the session record.

### Access control

- `/invite group` only works in group or topic scopes.
- `/invite user @name` and `/invite admin @name` require at least one real user mention.
- `/invite all group` lists bot-joined chats through the channel gateway and adds them to `allowedChats`.
- `/remove user @name`, `/remove admin @name`, and `/remove group` mirror invite validation.

### Diagnostics

- `/doctor` returns a concise low-sensitive status.
- `/doctor detail` returns expanded diagnostics.
- `feishu-codex doctor --json` returns machine-readable diagnostics.

## Callback Security

All state-changing command-card buttons must include a signed callback token with:

- command
- scope
- chat
- operator
- TTL
- nonce

The runtime must verify the token and re-run access control before executing the command.

## Real E2E Checks

Document comments and generic file attachments require real Feishu/Lark tests after permissions are granted. The code path must reject missing permissions clearly and the docs must include a repeatable checklist.
