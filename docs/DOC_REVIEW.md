# Document Review

Review date: 2026-06-05

Reviewed documents:

- `docs/ARCHITECTURE.md`
- `docs/SPEC.md`

## Summary

The documents now reflect a fixed V1 direction: personal local runtime, rich Feishu/Lark run cards by default, Codex TypeScript SDK as the execution backend, Codex API key auth as a required mode, profile-local Feishu/Lark CLI identity projection, and app-server reserved for later advanced lifecycle and approval mapping.

This is a good V1 shape. It is product-quality enough to feel useful from Feishu/Lark on day one, while avoiding the highest-complexity app-server approval lifecycle until the bridge has a stable event, policy, and card foundation.

## Decision Record

| Decision | Status | Review |
|---|---|---|
| Rich card first | Accepted for V1 | Correct for a polished remote-control experience. It raises renderer complexity, but makes stop/status/tool visibility usable. |
| Personal local mode | Accepted for V1 | Correct. It avoids premature team-hosting, containers, PR lifecycle, and multi-tenant isolation. |
| Feishu/Lark CLI identity | Accepted for V1 | Useful and powerful. Must be profile-local and policy-bound to avoid accidental credential leakage. |
| App-server | Reserved for V2 | Correct. Keep the runner interface ready, but do not build V1 execution or approval mapping on app-server. |
| Codex API key login | Accepted for V1 | Necessary for reliable remote operation from Feishu/Lark without interactive local Codex auth. |

## Findings

### P1: Codex API Key Mode Is the Highest Security Risk

API key mode enables stable remote operation, but it also means repo code, shell commands, or tool output could accidentally expose secrets if the environment is too broad.

Recommended action: inject the API key only into the Codex SDK child execution, never the connector process-wide environment. Keep sandbox permissions governed by the same profile policy as other auth modes, redact possible key echoes from rendered output when feasible, and include secret-resolution failures as pre-run errors.

### P1: Feishu/Lark CLI Identity Needs Strong Boundaries

V1 requires CLI identity projection. This is useful for letting Codex operate Feishu/Lark resources, but `user-default` identity in group chats can surprise users because Codex may act with a human's privileges.

Recommended action: default to `bot-only`, require explicit owner opt-in for `user-default`, keep CLI config under the profile directory, and include CLI identity preset/config digest in the policy fingerprint.

### P2: Rich Cards Must Be Built Before Broad Command Expansion

Since rich cards are now V1 default, `/stop`, `/status`, run terminal state, tool-call panels, and fallback rendering are part of the core product rather than polish.

Recommended action: implement the renderer early with a small but complete run card. Add template versioning and callback signing before adding many more commands.

### P2: App-server Deferral Is Correct but Requires Interface Discipline

The architecture reserves app-server for approval mapping and advanced lifecycle. This is fine, but if the SDK runner leaks into orchestration code, V2 will become expensive.

Recommended action: keep `CodexRunner` and `CodexBridgeEvent` as the only orchestration boundary. Do not let renderer, queue, or policy modules depend on SDK-specific event shapes.

### P3: Feishu/Lark App Permissions Are Still a Separate Spec Item

The current docs intentionally stay architecture-level and functional. Implementation still needs exact Feishu/Lark app permissions for IM, card callbacks, file download, document comments, and optional CLI operations.

Recommended action: add a short permissions matrix before coding the Feishu/Lark gateway.

## Completeness Check

Covered:

- Personal local V1 runtime.
- Feishu/Lark private, group, topic, card, and comment flows.
- Codex TypeScript SDK default runner.
- Codex API key, isolated Codex home, and optional user-auth inheritance.
- Profile-local Feishu/Lark CLI identity projection.
- Rich run cards, signed callbacks, stop button, and fallback rendering.
- Access control, workspace safety, session continuity, queueing, attachments, diagnostics, and daemon mode.
- App-server and approval mapping as V2 architecture.

Remaining implementation notes:

- Exact Feishu/Lark app permission scopes.
- Exact Codex SDK event type mapping.
- Exact CardKit JSON templates.
- Local keystore implementation details.
- Stream throttle defaults and platform rate-limit handling.
- Release packaging and npm distribution.

## Recommendation

Proceed to an implementation plan. The first coding milestone should be: profile creation with Codex API key secret storage, Feishu/Lark channel connection, rich run card skeleton with signed stop callback, and a minimal SDK runner that can execute one Codex turn in the selected local workspace.
