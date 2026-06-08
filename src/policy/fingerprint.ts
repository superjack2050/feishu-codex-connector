import { createHash } from 'node:crypto';
import type { ProfileConfig } from '../config/schema.js';

export interface PolicyFingerprintInput {
  scopeId: string;
  cwdRealpath: string;
  sandbox: string;
  networkAccess: boolean;
  accessDigest: unknown;
  resourceDigest: unknown;
  attachmentDigest: unknown;
  codexAuthMode: string;
  codexHome?: string;
  runtimeIdentity?: string;
  feishuCliIdentityPreset: string;
  feishuCliConfigDigest?: string;
}

export function policyFingerprint(input: PolicyFingerprintInput): string {
  return createHash('sha256').update(stableJson(input)).digest('base64url');
}

export function accessPolicyDigest(profile: ProfileConfig): string {
  return createHash('sha256')
    .update(stableJson({ permissions: profile.permissions, access: profile.access }))
    .digest('base64url');
}

export function stableJson(value: unknown): string {
  return JSON.stringify(sortValue(value));
}

function sortValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortValue);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .filter(([, entry]) => entry !== undefined)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, entry]) => [key, sortValue(entry)]),
    );
  }
  return value;
}
