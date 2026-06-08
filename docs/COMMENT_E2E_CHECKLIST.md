# Document Comment E2E Checklist

Use this checklist after the Feishu/Lark app has document-comment event permissions.

## Permissions

- Drive file comment read/reply permission is granted.
- Comment event subscription is enabled for supported file types.
- The bot can be mentioned in comments.

## Cases

1. Create a Docx comment and mention the bot.
2. Confirm the bridge logs a `comment` intake event.
3. Confirm the normalized scope starts with `comment:`.
4. Confirm Codex receives the comment prompt and quote context when available.
5. Confirm the final bridge reply is posted to the same comment thread as plain text.
6. Mention the bot again in the same comment thread and confirm the Codex thread resumes.
7. Create a Sheet comment and repeat the same flow.
8. Create a generic file comment and repeat the same flow.
9. Add a comment without mentioning the bot and confirm no run starts.
10. Remove comment permission and confirm `/doctor detail` points to missing comment capability or raw API errors.

## Expected State

- IM sessions and comment sessions do not share scope IDs.
- Comment replies never ask Codex to call comment APIs directly.
- Markdown/code fences are stripped or flattened before posting a comment reply.
