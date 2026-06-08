import type { ProfileConfig, BridgeAccessMode, CodexSandboxMode } from '../config/schema.js';
import type { BridgeMessage } from '../gateway/types.js';
import type { AccessDecision } from './access.js';
import { accessPolicyDigest, policyFingerprint, stableJson } from './fingerprint.js';
import { accessToSandbox, decideAccess } from './permissions.js';

export interface AgentAttachment {
  kind: 'image' | 'file';
  path?: string;
  name?: string;
  bytes?: number;
  mime?: string;
  required?: boolean;
  decision?: 'accepted' | 'rejected';
  reason?: string;
}

export interface RunPolicyInput {
  profile: ProfileConfig;
  scopeId: string;
  message: Pick<BridgeMessage, 'chatType'>;
  access: AccessDecision;
  cwdRealpath: string;
  prompt: string;
  attachments: AgentAttachment[];
  requestedAccess?: BridgeAccessMode;
  feishuCliConfigDigest?: string;
}

export type RunPolicyDecision =
  | {
      ok: true;
      access: BridgeAccessMode;
      sandbox: CodexSandboxMode;
      networkAccess: boolean;
      policyFingerprint: string;
      attachments: AgentAttachment[];
      runScopedEnv: Record<string, string>;
    }
  | {
      ok: false;
      rejectReason: {
        code:
          | 'access-denied'
          | 'user-cli-group-blocked'
          | 'attachment-policy'
          | 'prompt-empty';
        userVisible: string;
      };
    };

type RunPolicyRejectCode = Extract<RunPolicyDecision, { ok: false }>['rejectReason']['code'];

export function evaluateRunPolicy(input: RunPolicyInput): RunPolicyDecision {
  if (!input.access.ok) {
    return reject('access-denied', 'You are not allowed to use this bot in the current scope.');
  }
  if (input.prompt.trim().length === 0 && input.attachments.length === 0) {
    return reject('prompt-empty', 'Send a task or attachment for Codex to work on.');
  }
  const access = decideAccess(input.profile.permissions, input.requestedAccess);
  if (
    input.message.chatType !== 'private' &&
    input.profile.feishuCli.identityPreset === 'user-default' &&
    !input.profile.access.allowUserCliInGroups
  ) {
    return reject('user-cli-group-blocked', 'Personal Feishu/Lark CLI identity is disabled in group scopes.');
  }
  const attachments = decideAttachments(input.profile, input.attachments);
  const rejectedRequired = attachments.find((item) => item.required && item.decision === 'rejected');
  if (rejectedRequired) {
    return reject('attachment-policy', `Attachment rejected: ${rejectedRequired.reason ?? 'policy'}.`);
  }
  const sandbox = accessToSandbox(access);
  const fp = policyFingerprint({
    scopeId: input.scopeId,
    cwdRealpath: input.cwdRealpath,
    sandbox,
    networkAccess: input.profile.permissions.networkAccess,
    accessDigest: accessPolicyDigest(input.profile),
    resourceDigest: stableJson({}),
    attachmentDigest: stableJson(attachments.map((item) => ({ kind: item.kind, path: item.path, decision: item.decision }))),
    codexAuthMode: input.profile.codex.auth.mode,
    codexHome: input.profile.codex.codexHome,
    runtimeIdentity: input.profile.codex.backend,
    feishuCliIdentityPreset: input.profile.feishuCli.identityPreset,
    feishuCliConfigDigest: input.feishuCliConfigDigest,
  });
  return {
    ok: true,
    access,
    sandbox,
    networkAccess: input.profile.permissions.networkAccess,
    policyFingerprint: fp,
    attachments,
    runScopedEnv: {},
  };
}

function decideAttachments(profile: ProfileConfig, attachments: AgentAttachment[]): AgentAttachment[] {
  let total = 0;
  return attachments.map((attachment, index) => {
    if (attachment.decision === 'rejected') return attachment;
    const bytes = attachment.bytes ?? 0;
    total += bytes;
    if (index >= profile.attachments.maxCount) return rejectAttachment(attachment, 'too many attachments');
    if (total > profile.attachments.maxBytes) return rejectAttachment(attachment, 'attachment total too large');
    if (attachment.kind === 'image' && bytes > profile.attachments.imageMaxBytes) {
      return rejectAttachment(attachment, 'image too large');
    }
    if (attachment.kind === 'file' && bytes > profile.attachments.maxFileBytes) {
      return rejectAttachment(attachment, 'file too large');
    }
    return { ...attachment, decision: 'accepted' };
  });
}

function rejectAttachment(attachment: AgentAttachment, reason: string): AgentAttachment {
  return { ...attachment, decision: 'rejected', reason };
}

function reject(code: RunPolicyRejectCode, userVisible: string): RunPolicyDecision {
  return { ok: false, rejectReason: { code, userVisible } };
}
