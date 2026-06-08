import type { ProfileConfig } from '../config/schema.js';
import type { BridgeMessage, BridgeReply, ChannelGateway } from '../gateway/types.js';
import type { AccessDecision } from '../policy/access.js';
import { canRunAdminCommand } from '../policy/access.js';
import { resolveWorkspace } from '../policy/workspace.js';
import type { CodexRunner } from '../runner/types.js';
import { buildConfigCard, buildHelpCard, buildStatusCard, buildWorkspaceListCard } from '../render/command-cards.js';
import type { CallbackAuth } from '../render/callback-auth.js';
import type { SessionCatalog } from '../session/catalog.js';
import type { ResumeNonceStore } from '../session/resume-nonce.js';
import type { SessionStore } from '../session/store.js';
import type { WorkspaceStore } from '../workspace/store.js';

export interface CommandContext {
  profile: ProfileConfig;
  access: AccessDecision;
  message: BridgeMessage;
  sessions: SessionStore;
  sessionCatalog: SessionCatalog;
  workspaces: WorkspaceStore;
  runner: CodexRunner;
  stopScope: (scopeId: string) => Promise<boolean>;
  queueSnapshot: (scopeId: string) => unknown;
  processSnapshot?: () => Promise<unknown> | unknown;
  saveProfile?: (profile: ProfileConfig) => Promise<void>;
  callbackAuth?: CallbackAuth;
  formValues?: Record<string, unknown>;
  resumeNonces?: ResumeNonceStore;
  gateway?: ChannelGateway;
  lifecycle?: {
    exit?: (target?: string) => Promise<void>;
    reconnect?: () => Promise<void>;
  };
}

export type CommandResult =
  | { handled: false }
  | { handled: true; reply?: BridgeReply; sensitive?: boolean };

const ADMIN_COMMANDS = new Set(['/cd', '/ws', '/config', '/invite', '/remove', '/doctor', '/ps', '/exit', '/reconnect']);

export async function routeCommand(context: CommandContext): Promise<CommandResult> {
  const parsed = parseCommand(context.message.text);
  if (!parsed) return { handled: false };
  if (ADMIN_COMMANDS.has(parsed.name) && !canRunAdminCommand(context.access)) {
    return text('This command is limited to the owner or admins.');
  }
  switch (parsed.name) {
    case '/help':
      return card(buildHelpCard(context.profile, commandCardContext(context)));
    case '/status':
      return statusCard(context);
    case '/new':
    case '/reset':
      if (parsed.name === '/new' && parsed.args[0] === 'group') return newGroupCommand(context, parsed.args.slice(1).join(' '));
      await context.stopScope(context.message.scopeId);
      await context.sessions.clear(context.message.scopeId);
      await context.sessionCatalog.archiveScope(context.message.scopeId);
      return text('Session reset for this scope.');
    case '/cd':
      return cdCommand(context, parsed.args.join(' '));
    case '/ws':
      return workspaceCommand(context, parsed.args);
    case '/stop':
      return text((await context.stopScope(context.message.scopeId)) ? 'Stopping the current run.' : 'No active run in this scope.');
    case '/timeout':
      return timeoutCommand(context, parsed.args[0]);
    case '/config':
      return configCommand(context, parsed.args);
    case '/invite':
      return inviteCommand(context, parsed.args);
    case '/remove':
      return removeCommand(context, parsed.args);
    case '/doctor':
      return markdown(await doctorText(context, parsed.args[0] === 'detail'), true);
    case '/ps':
      return markdown(`Process registry:\n\n\`\`\`json\n${JSON.stringify((await context.processSnapshot?.()) ?? [], null, 2)}\n\`\`\``);
    case '/exit':
      if (!context.lifecycle?.exit) return text('Lifecycle controls are not available in this runtime.');
      await context.lifecycle?.exit?.(parsed.args[0]);
      return text('Exit requested.');
    case '/reconnect':
      if (!context.lifecycle?.reconnect) return text('Reconnect is not available in this runtime.');
      await context.lifecycle?.reconnect?.();
      return text('Reconnect requested.');
    case '/resume':
      return resumeCommand(context, parsed.args);
    default:
      return text(`Unknown command: ${parsed.name}`);
  }
}

export function parseCommand(text: string): { name: string; args: string[] } | undefined {
  const trimmed = text.trim();
  if (!trimmed.startsWith('/')) return undefined;
  const [name, ...args] = trimmed.split(/\s+/);
  return { name: name.toLowerCase(), args };
}

async function cdCommand(context: CommandContext, path: string): Promise<CommandResult> {
  const resolved = await resolveWorkspace(path);
  if (!resolved.ok) return text(resolved.userVisible);
  await context.stopScope(context.message.scopeId);
  await context.workspaces.setCwd(context.message.scopeId, resolved.cwdRealpath);
  await context.sessions.clear(context.message.scopeId);
  await context.sessionCatalog.archiveScope(context.message.scopeId);
  return text(`Workspace switched to ${resolved.cwdRealpath}. Session reset.`);
}

async function workspaceCommand(context: CommandContext, args: string[]): Promise<CommandResult> {
  const [sub, name] = args;
  if (sub === 'list') {
    const aliases = await context.workspaces.aliases();
    const current = await context.workspaces.cwdFor(context.message.scopeId);
    return card(buildWorkspaceListCard({ current, aliases, context: commandCardContext(context) }));
  }
  if (sub === 'save' && name) {
    const cwd = await context.workspaces.cwdFor(context.message.scopeId);
    if (!cwd) return text('No current workspace to save.');
    await context.workspaces.saveAlias(name, cwd);
    return text(`Saved workspace ${name}.`);
  }
  if (sub === 'add' && name && args[2]) {
    const resolved = await resolveWorkspace(args.slice(2).join(' '));
    if (!resolved.ok) return text(resolved.userVisible);
    await context.workspaces.saveAlias(name, resolved.cwdRealpath);
    return text(`Saved workspace ${name}: ${resolved.cwdRealpath}.`);
  }
  if (sub === 'use' && name) {
    const cwd = await context.workspaces.alias(name);
    if (!cwd) return text(`Workspace alias not found: ${name}`);
    const resolved = await resolveWorkspace(cwd);
    if (!resolved.ok) return text(resolved.userVisible);
    await context.workspaces.setCwd(context.message.scopeId, resolved.cwdRealpath);
    await context.sessions.clear(context.message.scopeId);
    await context.sessionCatalog.archiveScope(context.message.scopeId);
    return text(`Workspace switched to ${name}. Session reset.`);
  }
  if (sub === 'remove' && name) {
    await context.workspaces.removeAlias(name);
    return text(`Removed workspace ${name}.`);
  }
  return text('Usage: /ws list | /ws save <name> | /ws add <name> <path> | /ws use <name> | /ws remove <name>');
}

async function timeoutCommand(context: CommandContext, value: string | undefined): Promise<CommandResult> {
  const current = await context.sessions.get(context.message.scopeId);
  if (!value) {
    return text(`Current timeout: ${current?.idleTimeoutMinutes ?? context.profile.preferences.idleTimeoutMinutes ?? 'default'} minutes.`);
  }
  if (value === 'off' || value === 'default') await context.sessions.setTimeout(context.message.scopeId, undefined);
  else {
    const minutes = Number(value);
    if (!Number.isFinite(minutes) || minutes < 1 || minutes > 24 * 60) return text('Timeout must be 1-1440 minutes, off, or default.');
    await context.sessions.setTimeout(context.message.scopeId, Math.floor(minutes));
  }
  const next = await context.sessions.get(context.message.scopeId);
  return text(`Timeout updated: ${next?.idleTimeoutMinutes ?? context.profile.preferences.idleTimeoutMinutes ?? 'default'}.`);
}

async function inviteCommand(context: CommandContext, args: string[]): Promise<CommandResult> {
  const [kind, second] = args;
  if (kind === 'all' && second === 'group') {
    if (!context.gateway?.listJoinedChats) return text('The current channel cannot list joined groups.');
    const chats = await context.gateway.listJoinedChats();
    for (const chat of chats) addUnique(context.profile.access.allowedChats, chat.chatId);
    await context.saveProfile?.(context.profile);
    return text(`Access list updated. Added ${chats.length} groups.`);
  }
  if (kind === 'group') {
    if (!context.message.chatId || context.message.chatType === 'private') return text('/invite group must be used in a group or topic chat.');
    addUnique(context.profile.access.allowedChats, context.message.chatId);
  } else if (kind === 'admin') {
    const mentions = realUserMentions(context.message);
    if (mentions.length === 0) return text('Mention at least one user: /invite admin @name');
    for (const mention of mentions) addUnique(context.profile.access.admins, mention.id);
  } else if (kind === 'user') {
    const mentions = realUserMentions(context.message);
    if (mentions.length === 0) return text('Mention at least one user: /invite user @name');
    for (const mention of mentions) addUnique(context.profile.access.allowedUsers, mention.id);
  } else {
    return text('Usage: /invite user @name | /invite admin @name | /invite group | /invite all group');
  }
  await context.saveProfile?.(context.profile);
  return text('Access list updated.');
}

async function removeCommand(context: CommandContext, args: string[]): Promise<CommandResult> {
  const [kind] = args;
  if (kind === 'group' && context.message.chatId) {
    if (context.message.chatType === 'private') return text('/remove group must be used in a group or topic chat.');
    removeValue(context.profile.access.allowedChats, context.message.chatId);
  } else if (kind === 'admin') {
    const mentions = realUserMentions(context.message);
    if (mentions.length === 0) return text('Mention at least one user: /remove admin @name');
    for (const mention of mentions) removeValue(context.profile.access.admins, mention.id);
  } else if (kind === 'user') {
    const mentions = realUserMentions(context.message);
    if (mentions.length === 0) return text('Mention at least one user: /remove user @name');
    for (const mention of mentions) removeValue(context.profile.access.allowedUsers, mention.id);
  } else {
    return text('Usage: /remove user @name | /remove admin @name | /remove group');
  }
  await context.saveProfile?.(context.profile);
  return text('Access list updated.');
}

async function statusText(context: CommandContext): Promise<string> {
  const cwd = (await context.workspaces.cwdFor(context.message.scopeId)) ?? context.profile.workspaces.default ?? '(not set)';
  const session = await context.sessions.get(context.message.scopeId);
  return [
    `Profile: ${context.profile.name}`,
    `Tenant: ${context.profile.tenant}`,
    `Scope: ${context.message.scopeId}`,
    `Workspace: ${cwd}`,
    `Codex backend: ${context.profile.codex.backend}`,
    `Codex auth: ${context.profile.codex.auth.mode}`,
    `lark-cli: ${context.profile.feishuCli.identityPreset}`,
    `Access: ${context.profile.permissions.defaultAccess}/${context.profile.permissions.maxAccess}`,
    `Network: ${context.profile.permissions.networkAccess ? 'enabled' : 'disabled'}`,
    `Thread: ${session?.threadId ?? '(none)'}`,
    `Queue: ${JSON.stringify(context.queueSnapshot(context.message.scopeId))}`,
    `Actor: ${context.access.role}`,
  ].join('\n');
}

async function statusCard(context: CommandContext): Promise<CommandResult> {
  const cwd = (await context.workspaces.cwdFor(context.message.scopeId)) ?? context.profile.workspaces.default ?? '(not set)';
  const session = await context.sessions.get(context.message.scopeId);
  return card(
    buildStatusCard({
      profile: context.profile,
      scopeId: context.message.scopeId,
      workspace: cwd,
      threadId: session?.threadId,
      queue: context.queueSnapshot(context.message.scopeId),
      actorRole: context.access.role,
      context: commandCardContext(context),
    }),
  );
}

function commandCardContext(context: CommandContext) {
  return {
    scopeId: context.message.scopeId,
    chatId: context.message.chatId,
    chatType: context.message.chatType,
    operatorOpenId: context.message.actorId,
    callbackAuth: context.callbackAuth,
  };
}

async function doctorText(context: CommandContext, detail: boolean): Promise<string> {
  const availability = await context.runner.checkAvailability();
  const cwd = (await context.workspaces.cwdFor(context.message.scopeId)) ?? context.profile.workspaces.default;
  const workspace = await resolveWorkspace(cwd);
  const lines = [
    'Doctor report',
    `Profile: ${context.profile.name}`,
    `Backend: ${availability.label} (${availability.ok ? 'ok' : 'failed'})`,
    availability.detail ? `Backend detail: ${availability.detail}` : undefined,
    `Workspace: ${workspace.ok ? workspace.cwdRealpath : workspace.userVisible}`,
    `Sandbox: ${context.profile.permissions.defaultAccess}`,
    `Access: ${context.access.role}`,
    `Queue: ${JSON.stringify(context.queueSnapshot(context.message.scopeId))}`,
  ];
  if (detail) {
    lines.push(
      `App suffix: ${context.profile.app.id.slice(-6)}`,
      `Reply mode: ${context.profile.preferences.replyMode}`,
      `Tool calls: ${context.profile.preferences.showToolCalls ? 'show' : 'hide'}`,
      `Debounce: ${context.profile.preferences.debounceMs}ms`,
      `Max concurrency: ${context.profile.preferences.maxConcurrency}`,
      `Require mention in group: ${context.profile.access.requireMentionInGroup ? 'yes' : 'no'}`,
      `Allowed users: ${context.profile.access.allowedUsers.length}`,
      `Allowed chats: ${context.profile.access.allowedChats.length}`,
      `Admins: ${context.profile.access.admins.length}`,
    );
  }
  return lines
    .filter(Boolean)
    .join('\n');
}

function helpText(profile: ProfileConfig): string {
  return [
    `feishu-codex (${profile.codex.backend})`,
    '/new, /reset - clear current Codex thread',
    '/new group [name] - create a new Feishu/Lark group',
    '/cd <path> - switch workspace',
    '/ws list|save|add|use|remove - manage workspaces',
    '/resume, /resume use <nonce> - restore recent sessions',
    '/status - show current runtime state',
    '/stop - stop current run',
    '/timeout [N|off|default] - configure idle timeout',
    '/config, /config show - configure or show core settings',
    '/invite, /remove - manage access',
    '/doctor - diagnostics',
  ].join('\n');
}

function configText(profile: ProfileConfig): string {
  return JSON.stringify(
    {
      replyMode: profile.preferences.replyMode,
      showToolCalls: profile.preferences.showToolCalls,
      maxConcurrency: profile.preferences.maxConcurrency,
      requireMentionInGroup: profile.access.requireMentionInGroup,
      access: profile.permissions,
      codexAuth: profile.codex.auth.mode,
      feishuCli: profile.feishuCli.identityPreset,
    },
    null,
    2,
  );
}

async function configCommand(context: CommandContext, args: string[]): Promise<CommandResult> {
  if (args[0] === 'show') return markdown(configText(context.profile));
  if (args[0] === 'submit') {
    if (!context.formValues) return text('No config form values received.');
    const result = applyConfigForm(context.profile, context.formValues);
    if (!result.ok) return text(result.message);
    await context.saveProfile?.(context.profile);
    return text('Config updated.');
  }
  return card(buildConfigCard(context.profile, commandCardContext(context)));
}

async function resumeCommand(context: CommandContext, args: string[]): Promise<CommandResult> {
  if (!context.resumeNonces) return text('Resume controls are not available in this runtime.');
  if (args[0] === 'use') {
    const nonce = args[1];
    if (!nonce) return text('Usage: /resume use <nonce>');
    const key = context.resumeNonces.consume(nonce);
    if (!key) return text('Resume token expired or invalid.');
    const entry = await context.sessionCatalog.restoreActive(key);
    if (!entry || entry.scopeId !== context.message.scopeId) return text('Resume candidate is no longer available.');
    await context.sessions.set(context.message.scopeId, entry.codexThreadId, entry.cwdRealpath);
    return text(`Resumed thread ${entry.codexThreadId}.`);
  }
  const cwd = (await context.workspaces.cwdFor(context.message.scopeId)) ?? context.profile.workspaces.default;
  const workspace = await resolveWorkspace(cwd);
  if (!workspace.ok) return text(workspace.userVisible);
  const candidates = await context.sessionCatalog.recentForScopeWorkspace(context.message.scopeId, workspace.cwdRealpath, 8);
  if (candidates.length === 0) return text('No resumable sessions for this scope and workspace.');
  const lines = ['Resumable sessions:'];
  for (const entry of candidates) {
    const nonce = context.resumeNonces.issue(entry.key);
    lines.push(`- ${new Date(entry.updatedAt).toLocaleString()} ${entry.codexThreadId} -> /resume use ${nonce}`);
  }
  return markdown(lines.join('\n'));
}

async function newGroupCommand(context: CommandContext, rawName: string): Promise<CommandResult> {
  if (!canRunAdminCommand(context.access)) return text('Creating groups is limited to the owner or admins.');
  const name = rawName.trim() || defaultGroupName(context.profile.name);
  if (!context.gateway?.createGroupChat) return text('The current channel cannot create group chats.');
  const created = await context.gateway.createGroupChat({ name, inviteOpenId: context.message.actorId });
  const sourceCwd = (await context.workspaces.cwdFor(context.message.scopeId)) ?? context.profile.workspaces.default;
  if (sourceCwd) await context.workspaces.setCwd(`chat:${created.chatId}`, sourceCwd);
  const welcome = sourceCwd
    ? `Group created. Workspace inherited: ${sourceCwd}\n\nMention me with a task to start.`
    : 'Group created.\n\nMention me with a task to start.';
  await context.gateway.sendMessage({ chatId: created.chatId }, { mode: 'markdown', content: welcome }).catch(() => undefined);
  return text(`Created group ${created.name}.`);
}

function applyConfigForm(profile: ProfileConfig, form: Record<string, unknown>): { ok: true } | { ok: false; message: string } {
  const replyMode = stringForm(form.replyMode);
  if (replyMode && (replyMode === 'card' || replyMode === 'markdown' || replyMode === 'text')) profile.preferences.replyMode = replyMode;
  const showToolCalls = boolForm(form.showToolCalls);
  if (showToolCalls !== undefined) profile.preferences.showToolCalls = showToolCalls;
  const debounce = intForm(form.debounceMs);
  if (debounce !== undefined) {
    if (debounce < 0 || debounce > 60_000) return { ok: false, message: 'debounceMs must be 0-60000.' };
    profile.preferences.debounceMs = debounce;
  }
  const maxConcurrency = intForm(form.maxConcurrency);
  if (maxConcurrency !== undefined) {
    if (maxConcurrency < 1 || maxConcurrency > 50) return { ok: false, message: 'maxConcurrency must be 1-50.' };
    profile.preferences.maxConcurrency = maxConcurrency;
  }
  const idle = stringForm(form.idleTimeoutMinutes);
  if (idle !== undefined) {
    if (idle.trim() === '') delete profile.preferences.idleTimeoutMinutes;
    else {
      const minutes = Number(idle);
      if (!Number.isInteger(minutes) || minutes < 1 || minutes > 1440) return { ok: false, message: 'idleTimeoutMinutes must be blank or 1-1440.' };
      profile.preferences.idleTimeoutMinutes = minutes;
    }
  }
  const requireMention = boolForm(form.requireMentionInGroup);
  if (requireMention !== undefined) profile.access.requireMentionInGroup = requireMention;
  const identity = stringForm(form.larkCliIdentity);
  if (identity === 'bot-only' || identity === 'user-default' || identity === 'disabled') {
    profile.feishuCli.identityPreset = identity;
    profile.feishuCli.enabled = identity !== 'disabled';
  }
  const defaultAccess = stringForm(form.defaultAccess);
  if (defaultAccess === 'read-only' || defaultAccess === 'workspace' || defaultAccess === 'full') profile.permissions.defaultAccess = defaultAccess;
  const maxAccess = stringForm(form.maxAccess);
  if (maxAccess === 'read-only' || maxAccess === 'workspace' || maxAccess === 'full') profile.permissions.maxAccess = maxAccess;
  const network = boolForm(form.networkAccess);
  if (network !== undefined) profile.permissions.networkAccess = network;
  return { ok: true };
}

function stringForm(value: unknown): string | undefined {
  if (typeof value === 'string') return value;
  if (value && typeof value === 'object') {
    const raw = value as Record<string, unknown>;
    if (typeof raw.value === 'string') return raw.value;
  }
  return undefined;
}

function boolForm(value: unknown): boolean | undefined {
  const raw = stringForm(value);
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  return undefined;
}

function intForm(value: unknown): number | undefined {
  const raw = stringForm(value);
  if (raw === undefined || raw.trim() === '') return undefined;
  const num = Number(raw);
  return Number.isInteger(num) ? num : undefined;
}

function defaultGroupName(profileName: string): string {
  const now = new Date();
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${profileName} ${now.getMonth() + 1}-${now.getDate()} ${pad(now.getHours())}:${pad(now.getMinutes())}`;
}

function realUserMentions(message: BridgeMessage): Array<{ id: string }> {
  return message.mentions.filter((mention) => mention.id && !mention.isBot && !mention.isAll);
}

function text(content: string, sensitive = false): CommandResult {
  return { handled: true, sensitive, reply: { mode: 'text', content } };
}

function markdown(content: string, sensitive = false): CommandResult {
  return { handled: true, sensitive, reply: { mode: 'markdown', content } };
}

function card(content: unknown, sensitive = false): CommandResult {
  return { handled: true, sensitive, reply: { mode: 'card', content } };
}

function addUnique(values: string[], value: string): void {
  if (!values.includes(value)) values.push(value);
}

function removeValue(values: string[], value: string): void {
  const index = values.indexOf(value);
  if (index >= 0) values.splice(index, 1);
}
