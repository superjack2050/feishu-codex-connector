import type { BridgeAccessMode, CodexSandboxMode, PermissionConfig } from '../config/schema.js';

const ORDER: BridgeAccessMode[] = ['read-only', 'workspace', 'full'];

export function clampAccess(requested: BridgeAccessMode, max: BridgeAccessMode): BridgeAccessMode {
  return ORDER[Math.min(ORDER.indexOf(requested), ORDER.indexOf(max))] ?? 'read-only';
}

export function accessToSandbox(access: BridgeAccessMode): CodexSandboxMode {
  if (access === 'read-only') return 'read-only';
  if (access === 'workspace') return 'workspace-write';
  return 'danger-full-access';
}

export function decideAccess(config: PermissionConfig, requested?: BridgeAccessMode): BridgeAccessMode {
  return clampAccess(requested ?? config.defaultAccess, config.maxAccess);
}
