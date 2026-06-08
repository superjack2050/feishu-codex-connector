import { profilePaths } from './paths.js';

export type Tenant = 'feishu' | 'lark';
export type BridgeAccessMode = 'read-only' | 'workspace' | 'full';
export type CodexSandboxMode = 'read-only' | 'workspace-write' | 'danger-full-access';
export type CodexBackend = 'sdk' | 'exec-json' | 'app-server';
export type CodexAuthMode = 'api-key' | 'codex-home' | 'inherit-user';
export type ReplyMode = 'card' | 'markdown' | 'text';
export type LarkCliIdentityPreset = 'bot-only' | 'user-default' | 'disabled';

export type SecretRef =
  | { source: 'keystore'; id: string }
  | { source: 'env'; name: string }
  | { source: 'file'; path: string }
  | { source: 'exec'; command: string; args?: string[] };

export interface ProfileAccess {
  allowedUsers: string[];
  allowedChats: string[];
  admins: string[];
  requireMentionInGroup: boolean;
  allowUserCliInGroups: boolean;
}

export interface PermissionConfig {
  defaultAccess: BridgeAccessMode;
  maxAccess: BridgeAccessMode;
  networkAccess: boolean;
}

export interface AppConfig {
  id: string;
  secret: SecretRef;
}

export interface CodexAuthConfig {
  mode: CodexAuthMode;
  apiKey?: SecretRef;
}

export interface CodexConfig {
  backend: CodexBackend;
  auth: CodexAuthConfig;
  codexHome: string;
  inheritUserCodexHome: boolean;
  codexPath?: string;
  baseUrl?: string;
  config?: Record<string, unknown>;
}

export interface FeishuCliConfig {
  enabled: boolean;
  identityPreset: LarkCliIdentityPreset;
  configDir: string;
}

export interface AttachmentConfig {
  maxCount: number;
  maxBytes: number;
  maxFileBytes: number;
  imageMaxBytes: number;
  cacheTtlMs: number;
}

export interface PreferencesConfig {
  replyMode: ReplyMode;
  showToolCalls: boolean;
  maxConcurrency: number;
  debounceMs: number;
  idleTimeoutMinutes?: number;
}

export interface ProfileConfig {
  schemaVersion: 1;
  name: string;
  tenant: Tenant;
  app: AppConfig;
  codex: CodexConfig;
  feishuCli: FeishuCliConfig;
  permissions: PermissionConfig;
  access: ProfileAccess;
  preferences: PreferencesConfig;
  attachments: AttachmentConfig;
  workspaces: {
    default?: string;
  };
}

export interface CreateProfileInput {
  name: string;
  tenant: Tenant;
  appId: string;
  appSecret: SecretRef;
  codexAuth: CodexAuthConfig;
  workspace?: string;
  home?: string;
  codexBackend?: CodexBackend;
  codexPath?: string;
}

export function createDefaultProfileConfig(input: CreateProfileInput): ProfileConfig {
  const paths = profilePaths(input.name, input.home);
  return normalizeProfileConfig({
    schemaVersion: 1,
    name: input.name,
    tenant: input.tenant,
    app: {
      id: input.appId,
      secret: input.appSecret,
    },
    codex: {
      backend: input.codexBackend ?? 'sdk',
      auth: input.codexAuth,
      codexHome: paths.codexHome,
      inheritUserCodexHome: input.codexAuth.mode === 'inherit-user',
      ...(input.codexPath ? { codexPath: input.codexPath } : {}),
    },
    feishuCli: {
      enabled: true,
      identityPreset: 'bot-only',
      configDir: paths.feishuCliDir,
    },
    permissions: {
      defaultAccess: 'workspace',
      maxAccess: 'workspace',
      networkAccess: false,
    },
    access: {
      allowedUsers: [],
      allowedChats: [],
      admins: [],
      requireMentionInGroup: true,
      allowUserCliInGroups: false,
    },
    preferences: {
      replyMode: 'card',
      showToolCalls: true,
      maxConcurrency: 2,
      debounceMs: 600,
    },
    attachments: {
      maxCount: 10,
      maxBytes: 100 * 1024 * 1024,
      maxFileBytes: 25 * 1024 * 1024,
      imageMaxBytes: 25 * 1024 * 1024,
      cacheTtlMs: 24 * 60 * 60 * 1000,
    },
    workspaces: input.workspace ? { default: input.workspace } : {},
  });
}

export function normalizeProfileConfig(value: unknown): ProfileConfig {
  if (!isRecord(value)) throw new Error('profile config must be an object');
  if (value.schemaVersion !== 1) throw new Error('profile schemaVersion must be 1');
  const name = stringRequired(value.name, 'name');
  const tenant = value.tenant === 'feishu' || value.tenant === 'lark' ? value.tenant : fail('tenant must be feishu or lark');
  const app = normalizeApp(value.app);
  const codex = normalizeCodex(value.codex, name);
  const feishuCli = normalizeFeishuCli(value.feishuCli, name);
  return {
    schemaVersion: 1,
    name,
    tenant,
    app,
    codex,
    feishuCli,
    permissions: normalizePermissions(value.permissions),
    access: normalizeAccess(value.access),
    preferences: normalizePreferences(value.preferences),
    attachments: normalizeAttachments(value.attachments),
    workspaces: normalizeWorkspaces(value.workspaces),
  };
}

export function isSecretRef(value: unknown): value is SecretRef {
  if (!isRecord(value) || typeof value.source !== 'string') return false;
  if (value.source === 'keystore') return typeof value.id === 'string' && value.id.length > 0;
  if (value.source === 'env') return typeof value.name === 'string' && value.name.length > 0;
  if (value.source === 'file') return typeof value.path === 'string' && value.path.length > 0;
  if (value.source === 'exec') {
    return typeof value.command === 'string' && (!value.args || Array.isArray(value.args) && stringArray(value.args).length === value.args.length);
  }
  return false;
}

export function redactProfileConfig(profile: ProfileConfig): ProfileConfig {
  return JSON.parse(
    JSON.stringify(profile, (_key, value) => {
      if (isSecretRef(value)) return { ...value, redacted: true };
      return value;
    }),
  ) as ProfileConfig;
}

function normalizeApp(value: unknown): AppConfig {
  if (!isRecord(value)) throw new Error('app config is required');
  const id = stringRequired(value.id, 'app.id');
  if (!isSecretRef(value.secret)) throw new Error('app.secret must be a secret reference');
  return { id, secret: value.secret };
}

function normalizeCodex(value: unknown, name: string): CodexConfig {
  if (!isRecord(value)) throw new Error('codex config is required');
  const backend =
    value.backend === 'sdk' || value.backend === 'exec-json' || value.backend === 'app-server'
      ? value.backend
      : 'sdk';
  const auth = normalizeCodexAuth(value.auth);
  const paths = profilePaths(name);
  return {
    backend,
    auth,
    codexHome: typeof value.codexHome === 'string' ? value.codexHome : paths.codexHome,
    inheritUserCodexHome: Boolean(value.inheritUserCodexHome),
    ...(typeof value.codexPath === 'string' ? { codexPath: value.codexPath } : {}),
    ...(typeof value.baseUrl === 'string' ? { baseUrl: value.baseUrl } : {}),
    ...(isRecord(value.config) ? { config: value.config } : {}),
  };
}

function normalizeCodexAuth(value: unknown): CodexAuthConfig {
  if (!isRecord(value)) throw new Error('codex.auth is required');
  if (value.mode === 'api-key') {
    if (!isSecretRef(value.apiKey)) throw new Error('codex.auth.apiKey must be a secret reference');
    return { mode: 'api-key', apiKey: value.apiKey };
  }
  if (value.mode === 'codex-home') return { mode: 'codex-home' };
  if (value.mode === 'inherit-user') return { mode: 'inherit-user' };
  throw new Error('codex.auth.mode must be api-key, codex-home, or inherit-user');
}

function normalizeFeishuCli(value: unknown, name: string): FeishuCliConfig {
  const paths = profilePaths(name);
  if (!isRecord(value)) {
    return { enabled: true, identityPreset: 'bot-only', configDir: paths.feishuCliDir };
  }
  const preset =
    value.identityPreset === 'user-default' || value.identityPreset === 'disabled'
      ? value.identityPreset
      : 'bot-only';
  return {
    enabled: value.enabled !== false && preset !== 'disabled',
    identityPreset: preset,
    configDir: typeof value.configDir === 'string' ? value.configDir : paths.feishuCliDir,
  };
}

function normalizePermissions(value: unknown): PermissionConfig {
  const raw = isRecord(value) ? value : {};
  return {
    defaultAccess: accessMode(raw.defaultAccess, 'workspace'),
    maxAccess: accessMode(raw.maxAccess, 'workspace'),
    networkAccess: Boolean(raw.networkAccess),
  };
}

function normalizeAccess(value: unknown): ProfileAccess {
  const raw = isRecord(value) ? value : {};
  return {
    allowedUsers: stringArray(raw.allowedUsers),
    allowedChats: stringArray(raw.allowedChats),
    admins: stringArray(raw.admins),
    requireMentionInGroup: raw.requireMentionInGroup !== false,
    allowUserCliInGroups: Boolean(raw.allowUserCliInGroups),
  };
}

function normalizePreferences(value: unknown): PreferencesConfig {
  const raw = isRecord(value) ? value : {};
  return {
    replyMode: raw.replyMode === 'markdown' || raw.replyMode === 'text' ? raw.replyMode : 'card',
    showToolCalls: raw.showToolCalls !== false,
    maxConcurrency: positiveInt(raw.maxConcurrency, 2),
    debounceMs: positiveInt(raw.debounceMs, 600),
    ...(typeof raw.idleTimeoutMinutes === 'number' ? { idleTimeoutMinutes: raw.idleTimeoutMinutes } : {}),
  };
}

function normalizeAttachments(value: unknown): AttachmentConfig {
  const raw = isRecord(value) ? value : {};
  return {
    maxCount: positiveInt(raw.maxCount, 10),
    maxBytes: positiveInt(raw.maxBytes, 100 * 1024 * 1024),
    maxFileBytes: positiveInt(raw.maxFileBytes, 25 * 1024 * 1024),
    imageMaxBytes: positiveInt(raw.imageMaxBytes, 25 * 1024 * 1024),
    cacheTtlMs: positiveInt(raw.cacheTtlMs, 24 * 60 * 60 * 1000),
  };
}

function normalizeWorkspaces(value: unknown): ProfileConfig['workspaces'] {
  const raw = isRecord(value) ? value : {};
  return typeof raw.default === 'string' && raw.default.length > 0 ? { default: raw.default } : {};
}

function accessMode(value: unknown, fallback: BridgeAccessMode): BridgeAccessMode {
  return value === 'read-only' || value === 'workspace' || value === 'full' ? value : fallback;
}

function positiveInt(value: unknown, fallback: number): number {
  return Number.isInteger(value) && Number(value) > 0 ? Number(value) : fallback;
}

function stringRequired(value: unknown, label: string): string {
  if (typeof value === 'string' && value.length > 0) return value;
  throw new Error(`${label} is required`);
}

function stringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : [];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function fail(message: string): never {
  throw new Error(message);
}
