import type { ProfileConfig } from '../config/schema.js';
import type { FeishuCard } from './card.js';
import type { CallbackAuth } from './callback-auth.js';

export interface CommandCardContext {
  scopeId: string;
  chatId?: string;
  chatType?: string;
  operatorOpenId?: string;
  callbackAuth?: CallbackAuth;
}

export interface StatusCardInput {
  profile: ProfileConfig;
  scopeId: string;
  workspace: string;
  threadId?: string;
  queue: unknown;
  actorRole: string;
  context: CommandCardContext;
}

export function buildHelpCard(profile: ProfileConfig, context: CommandCardContext): FeishuCard {
  return card('feishu-codex help', 'blue', [
    markdown(
      [
        `**Backend** ${profile.codex.backend}`,
        '',
        '`/new` clear current Codex thread',
        '`/new group [name]` create a new group chat',
        '`/resume` list recoverable sessions',
        '`/cd <path>` switch workspace',
        '`/ws list|save|add|use|remove` manage workspaces',
        '`/status` show runtime state',
        '`/stop` stop current run',
        '`/timeout <minutes|off|default>` set scope timeout',
        '`/config` configure connector behavior',
        '`/invite`, `/remove` manage access',
        '`/doctor` diagnostics',
      ].join('\n'),
    ),
    actions([
      button('Status', '/status', context, 'primary'),
      button('Workspaces', '/ws list', context),
      button('Config', '/config', context),
      button('New session', '/new', context, 'danger'),
    ]),
  ]);
}

export function buildStatusCard(input: StatusCardInput): FeishuCard {
  return card('feishu-codex status', 'green', [
    markdown(
      [
        `**Profile** ${input.profile.name}`,
        `**Tenant** ${input.profile.tenant}`,
        `**Scope** ${input.scopeId}`,
        `**Workspace** ${input.workspace}`,
        `**Codex** ${input.profile.codex.backend} / ${input.profile.codex.auth.mode}`,
        `**lark-cli** ${input.profile.feishuCli.identityPreset}`,
        `**Access** ${input.profile.permissions.defaultAccess}/${input.profile.permissions.maxAccess}`,
        `**Network** ${input.profile.permissions.networkAccess ? 'enabled' : 'disabled'}`,
        `**Thread** ${input.threadId ?? '(none)'}`,
        `**Queue** ${queueSummary(input.queue)}`,
        `**Actor** ${input.actorRole}`,
      ].join('\n'),
    ),
    actions([
      button('Refresh', '/status', input.context, 'primary'),
      button('Workspaces', '/ws list', input.context),
      button('New session', '/new', input.context, 'danger'),
    ]),
  ]);
}

export function buildWorkspaceListCard(input: {
  current?: string;
  aliases: Record<string, string>;
  context: CommandCardContext;
}): FeishuCard {
  const rows: unknown[] = [markdown(`**Current** ${input.current ?? '(not set)'}`)];
  const entries = Object.entries(input.aliases);
  if (entries.length === 0) {
    rows.push(markdown('No saved workspaces.'));
  } else {
    for (const [name, path] of entries) {
      rows.push(markdown(`**${escapeMarkdown(name)}**\n${escapeMarkdown(path)}`));
      rows.push(actions([button('Use', `/ws use ${name}`, input.context, 'primary'), button('Remove', `/ws remove ${name}`, input.context, 'danger')]));
    }
  }
  rows.push(actions([button('Refresh', '/ws list', input.context)]));
  return card('workspaces', 'blue', rows);
}

export function buildConfigCard(profile: ProfileConfig, context: CommandCardContext): FeishuCard {
  const submitValue = commandValue('/config submit', context);
  return card('feishu-codex config', 'blue', [
    markdown('**Preferences**'),
    {
      tag: 'form',
      name: 'config_form',
      elements: [
        select('replyMode', profile.preferences.replyMode, [
          ['card', 'Card'],
          ['markdown', 'Markdown'],
          ['text', 'Text'],
        ]),
        select('showToolCalls', profile.preferences.showToolCalls ? 'true' : 'false', [
          ['true', 'Show tools'],
          ['false', 'Hide tools'],
        ]),
        input('debounceMs', String(profile.preferences.debounceMs), 'Debounce ms'),
        input('maxConcurrency', String(profile.preferences.maxConcurrency), 'Max concurrency'),
        input('idleTimeoutMinutes', String(profile.preferences.idleTimeoutMinutes ?? ''), 'Default timeout minutes'),
        select('requireMentionInGroup', profile.access.requireMentionInGroup ? 'true' : 'false', [
          ['true', 'Require @ in groups'],
          ['false', 'No @ required'],
        ]),
        select('larkCliIdentity', profile.feishuCli.identityPreset, [
          ['bot-only', 'Bot only'],
          ['user-default', 'User default'],
          ['disabled', 'Disabled'],
        ]),
        select('defaultAccess', profile.permissions.defaultAccess, [
          ['read-only', 'Read only'],
          ['workspace', 'Workspace'],
          ['full', 'Full'],
        ]),
        select('maxAccess', profile.permissions.maxAccess, [
          ['read-only', 'Read only'],
          ['workspace', 'Workspace'],
          ['full', 'Full'],
        ]),
        select('networkAccess', profile.permissions.networkAccess ? 'true' : 'false', [
          ['false', 'Network off'],
          ['true', 'Network on'],
        ]),
        {
          tag: 'action',
          actions: [
            {
              tag: 'button',
              text: { tag: 'plain_text', content: 'Save' },
              type: 'primary',
              form_action_type: 'submit',
              value: submitValue,
            },
          ],
        },
      ],
    },
    markdown(
      [
        `**Allowed users** ${profile.access.allowedUsers.length}`,
        `**Allowed chats** ${profile.access.allowedChats.length}`,
        `**Admins** ${profile.access.admins.length}`,
      ].join('\n'),
    ),
  ]);
}

function card(title: string, template: string, elements: unknown[]): FeishuCard {
  return {
    config: { wide_screen_mode: true, update_multi: true },
    header: { title: { tag: 'plain_text', content: title }, template },
    elements,
  };
}

function markdown(content: string): unknown {
  return { tag: 'div', text: { tag: 'lark_md', content } };
}

function actions(items: unknown[]): unknown {
  return { tag: 'action', actions: items };
}

function button(label: string, command: string, context: CommandCardContext, type?: string): unknown {
  return {
    tag: 'button',
    text: { tag: 'plain_text', content: label },
    type: type ?? 'default',
    value: commandValue(command, context),
  };
}

function commandValue(command: string, context: CommandCardContext): Record<string, unknown> {
  const token =
    context.callbackAuth && context.chatId && context.operatorOpenId
      ? context.callbackAuth.sign({
          runId: 'command',
          scopeId: context.scopeId,
          chatId: context.chatId,
          operatorOpenId: context.operatorOpenId,
          action: command,
          policyFingerprint: 'command',
          ttlMs: 10 * 60 * 1000,
        })
      : undefined;
  return {
    kind: 'feishu-codex.command',
    command,
    ...(token ? { token } : {}),
    scopeId: context.scopeId,
    chatId: context.chatId,
    chatType: context.chatType,
  };
}

function select(name: string, initial: string, options: Array<[string, string]>): unknown {
  return {
    tag: 'select_static',
    name,
    initial_option: initial,
    options: options.map(([value, label]) => ({ text: { tag: 'plain_text', content: label }, value })),
  };
}

function input(name: string, value: string, placeholder: string): unknown {
  return {
    tag: 'input',
    name,
    default_value: value,
    placeholder: { tag: 'plain_text', content: placeholder },
    input_type: 'text',
  };
}

function escapeMarkdown(value: string): string {
  return value.replace(/([*_`])/g, '\\$1');
}

function queueSummary(value: unknown): string {
  const root = record(value);
  const run = record(root.run);
  const pending = record(root.pending);
  const pool = record(run.pool);
  const active = booleanText(run.active);
  const runQueued = numberText(run.queued);
  const poolActive = numberText(pool.active);
  const poolQueued = numberText(pool.queued);
  const poolMax = numberText(pool.maxConcurrency);
  const pendingQueued = numberText(pending.queued);
  const pendingBlocked = booleanText(pending.blocked);
  return `run active ${active}, run queued ${runQueued}, pool ${poolActive}/${poolMax} active ${poolQueued} waiting, pending ${pendingQueued}, blocked ${pendingBlocked}`;
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
}

function numberText(value: unknown): string {
  return typeof value === 'number' && Number.isFinite(value) ? String(value) : '-';
}

function booleanText(value: unknown): string {
  return value === true ? 'yes' : 'no';
}
