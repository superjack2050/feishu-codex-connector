# Feishu Codex Connector

Feishu Codex Connector is an unofficial Feishu/Lark bot and local bridge for OpenAI Codex. It lets you send coding tasks from Feishu or Lark chat, run Codex in a controlled local workspace, and stream the result back through rich cards, messages, and document comments.

Use it when you want a personal AI coding agent in Feishu/Lark that can work with local repositories, preserve Codex sessions, switch workspaces, and keep app secrets and OpenAI API keys in a profile-local encrypted keystore.

## At A Glance

| Item | Value |
| --- | --- |
| npm package | `feishu-codex-connector` |
| CLI command | `feishu-codex` |
| Runtime | Node.js `>=20.12.0` |
| Chat platforms | Feishu and Lark |
| Codex auth | OpenAI API key, local Codex state, or inherited user auth |
| Local state | `~/.feishu-codex` |

## Features

- Run OpenAI Codex from Feishu/Lark direct messages, groups, and document comments.
- Bootstrap a Feishu/Lark PersonalAgent app with a terminal QR-code wizard.
- Receive events through Feishu/Lark persistent connection mode.
- Stream Codex progress and command completion through rich interactive cards.
- Manage workspace aliases, session reset/resume, timeouts, diagnostics, and process lifecycle from chat.
- Store app secrets and Codex API keys as profile-scoped secret references instead of plaintext config.
- Restrict access with owner, admin, user, and group allow lists.

## Install

Install from npm:

```bash
npm install -g feishu-codex-connector
feishu-codex run
```

Or run from a local checkout:

```bash
pnpm install
pnpm build
node bin/feishu-codex.mjs run
```

## First Run

The first run starts a PersonalAgent bootstrap wizard:

1. The terminal renders a QR code.
2. Scan it with the Feishu/Lark app.
3. Pick or create a PersonalAgent app.
4. The connector initializes a Codex agent profile.
5. Config is written to `~/.feishu-codex/config.json`; profile state is written under `~/.feishu-codex/profiles/<profile>/`.

If `OPENAI_API_KEY` is present, the wizard uses API-key auth. Otherwise it tries to reuse local Codex state when available.

If you already have a PersonalAgent app, skip QR creation:

```bash
feishu-codex run \
  --app-id cli_xxx \
  --app-secret "$FEISHU_APP_SECRET"
```

## Manual Profile

Create a profile explicitly when you already know the Feishu/Lark app credentials and target workspace:

```bash
feishu-codex profile create default \
  --tenant feishu \
  --app-id cli_xxx \
  --app-secret "$FEISHU_APP_SECRET" \
  --codex-auth api-key \
  --codex-api-key "$OPENAI_API_KEY" \
  --workspace /absolute/project/path

feishu-codex run --profile default
```

Normal profile config stores only secret references. App secrets and Codex API keys are stored in the profile-local encrypted keystore under `~/.feishu-codex/profiles/<name>/`.

## Feishu/Lark Events

The default runtime uses the Feishu/Lark persistent connection:

```bash
feishu-codex run --profile default
```

When startup succeeds, the terminal should show `ws client ready`. Send `/status` in the bot DM or an authorized group to verify message delivery.

If the WebSocket connects but messages do not arrive, check the app's Events & Callbacks settings in Feishu/Lark Open Platform:

1. Event subscription mode is set to persistent connection.
2. `im.message.receive_v1` is subscribed.
3. Callback subscription mode is set to persistent connection.
4. `card.action.trigger` is subscribed if card buttons are used.

`--poll-chat <chat_id>` is only a diagnostic fallback for apps whose event subscription is not configured yet.

## CLI Commands

```bash
feishu-codex profile list
feishu-codex profile export default
feishu-codex run --profile default
feishu-codex start --profile default
feishu-codex status --profile default
feishu-codex stop --profile default
feishu-codex ps
feishu-codex doctor --profile default --json
```

## Chat Commands

| Command | Purpose |
| --- | --- |
| `/help` | Show the help card |
| `/status` | Show profile, workspace, session, and queue status |
| `/new`, `/reset` | Reset the current scope's Codex session |
| `/new group [name]` | Create a new Feishu/Lark group and inherit the current workspace |
| `/resume`, `/resume use <nonce>` | List and restore recent sessions for the current workspace |
| `/cd <path>` | Switch the current scope workspace |
| `/ws list` | List workspace aliases |
| `/ws save <name>` | Save the current workspace as an alias |
| `/ws add <name> <path>` | Save a specific path as a workspace alias |
| `/ws use <name>` | Switch to a workspace alias |
| `/ws remove <name>` | Remove a workspace alias |
| `/stop` | Stop the current run |
| `/timeout <minutes\|off\|default>` | Set the current scope idle timeout |
| `/config`, `/config show` | Edit or inspect profile settings |
| `/invite`, `/remove` | Manage access lists |
| `/doctor`, `/doctor detail` | Run diagnostics |
| `/ps`, `/exit <id>`, `/reconnect` | Manage the local connector process |

## Security

- Secrets are not written as plaintext in normal profile config.
- App secrets and OpenAI API keys are resolved through profile-scoped secret references.
- Rendered run output is redacted for common API-key and app-secret patterns.
- Codex receives an explicit prompt rule not to inspect or reveal bridge secret files.
- The connector is designed for personal local operation; review workspace permissions before granting group access.

## FAQ

**Is this an official Feishu, Lark, or OpenAI project?**  
No. This is an independent connector for Feishu/Lark and OpenAI Codex.

**Does it work with both Feishu and Lark?**  
Yes. Use `--tenant feishu` or `--tenant lark` when creating a profile.

**Do I need an OpenAI API key?**  
API-key auth is the most predictable remote mode. The connector can also use local Codex state or inherited user auth when configured.

**Where are local files stored?**  
The default state directory is `~/.feishu-codex`.

## Documentation

- [Architecture](./docs/ARCHITECTURE.md)
- [Functional Specification](./docs/SPEC.md)
- [Feature Parity Specification](./docs/FEATURE_PARITY_SPEC.md)
- [Command Completion Specification](./docs/COMMAND_COMPLETION_SPEC.md)
- [Feishu/Lark Permissions](./docs/FEISHU_PERMISSIONS.md)

## License

MIT
