import type { ProfileConfig } from '../config/schema.js';
import { SecretResolver } from '../config/secret-resolver.js';
import { projectLarkCliIdentity } from '../lark-cli/profile-projection.js';
import type { AccessDecision } from '../policy/access.js';
import type { AgentAttachment } from '../policy/run-policy.js';
import { evaluateRunPolicy, type RunPolicyDecision } from '../policy/run-policy.js';
import { resolveWorkspace, type WorkspaceResult } from '../policy/workspace.js';
import type { CodexBridgeEvent, CodexRunHandle, CodexRunner } from '../runner/types.js';
import type { SessionCatalog } from '../session/catalog.js';
import type { SessionStore } from '../session/store.js';
import type { WorkspaceStore } from '../workspace/store.js';
import type { BridgeMessage } from '../gateway/types.js';

export interface StartRunInput {
  profile: ProfileConfig;
  runner: CodexRunner;
  secretResolver: SecretResolver;
  sessions: SessionStore;
  sessionCatalog: SessionCatalog;
  workspaces: WorkspaceStore;
  message: BridgeMessage;
  access: AccessDecision;
  prompt: string;
  attachments: AgentAttachment[];
  runId: string;
  now?: number;
  onEvent?: (event: CodexBridgeEvent) => void | Promise<void>;
}

export type StartRunResult =
  | {
      ok: true;
      handle: CodexRunHandle;
      cwdRealpath: string;
      policy: Extract<RunPolicyDecision, { ok: true }>;
      resumeFrom?: string;
    }
  | {
      ok: false;
      workspace?: WorkspaceResult;
      policy?: Extract<RunPolicyDecision, { ok: false }>;
      userVisible: string;
      code: string;
    };

export async function startRun(input: StartRunInput): Promise<StartRunResult> {
  const requested = (await input.workspaces.cwdFor(input.message.scopeId)) ?? input.profile.workspaces.default;
  const workspace = await resolveWorkspace(requested);
  if (!workspace.ok) {
    return { ok: false, workspace, code: workspace.reason, userVisible: workspace.userVisible };
  }
  const cli = await projectLarkCliIdentity(input.profile);
  const policy = evaluateRunPolicy({
    profile: input.profile,
    scopeId: input.message.scopeId,
    message: input.message,
    access: input.access,
    cwdRealpath: workspace.cwdRealpath,
    prompt: input.prompt,
    attachments: input.attachments,
    feishuCliConfigDigest: cli.configDigest,
  });
  if (!policy.ok) {
    return { ok: false, policy, code: policy.rejectReason.code, userVisible: policy.rejectReason.userVisible };
  }

  const existing = await input.sessionCatalog.activeFor({
    scopeId: input.message.scopeId,
    cwdRealpath: workspace.cwdRealpath,
    policyFingerprint: policy.policyFingerprint,
  });
  const apiKey =
    input.profile.codex.auth.mode === 'api-key' && input.profile.codex.auth.apiKey
      ? await input.secretResolver.resolve(input.profile.codex.auth.apiKey)
      : undefined;
  const session = await input.sessions.get(input.message.scopeId);
  const idleTimeoutMinutes = session?.idleTimeoutMinutes ?? input.profile.preferences.idleTimeoutMinutes;
  const runInput = {
    runId: input.runId,
    prompt: input.prompt,
    cwdRealpath: workspace.cwdRealpath,
    threadId: existing?.codexThreadId,
    sandbox: policy.sandbox,
    networkAccess: policy.networkAccess,
    imagePaths: policy.attachments
      .filter((attachment) => attachment.kind === 'image' && attachment.decision === 'accepted' && attachment.path)
      .map((attachment) => attachment.path as string),
    env: cli.env,
    apiKey,
    baseUrl: input.profile.codex.baseUrl,
    codexHome: input.profile.codex.inheritUserCodexHome ? undefined : input.profile.codex.codexHome,
    codexPath: input.profile.codex.codexPath,
    config: input.profile.codex.config,
    idleTimeoutMs: idleTimeoutMinutes ? idleTimeoutMinutes * 60 * 1000 : undefined,
  };
  const handle = existing?.codexThreadId
    ? await input.runner.resume(existing.codexThreadId, runInput)
    : await input.runner.start(runInput);

  void consumeEvents({
    handle,
    sessions: input.sessions,
    catalog: input.sessionCatalog,
    scopeId: input.message.scopeId,
    cwdRealpath: workspace.cwdRealpath,
    policyFingerprint: policy.policyFingerprint,
    onEvent: input.onEvent,
  });

  return {
    ok: true,
    handle,
    cwdRealpath: workspace.cwdRealpath,
    policy,
    ...(existing?.codexThreadId ? { resumeFrom: existing.codexThreadId } : {}),
  };
}

async function consumeEvents(input: {
  handle: CodexRunHandle;
  sessions: SessionStore;
  catalog: SessionCatalog;
  scopeId: string;
  cwdRealpath: string;
  policyFingerprint: string;
  onEvent?: (event: CodexBridgeEvent) => void | Promise<void>;
}): Promise<void> {
  for await (const event of input.handle.events) {
    if (event.type === 'thread') {
      await input.sessions.set(input.scopeId, event.threadId, input.cwdRealpath);
      await input.catalog.upsertActive({
        scopeId: input.scopeId,
        cwdRealpath: input.cwdRealpath,
        policyFingerprint: input.policyFingerprint,
        codexThreadId: event.threadId,
      });
    }
    await input.onEvent?.(event);
  }
}
