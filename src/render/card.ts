import type { CallbackAuth } from './callback-auth.js';
import type { RunState } from './run-state.js';

export interface RunCardContext {
  scopeId: string;
  chatId: string;
  operatorOpenId: string;
  policyFingerprint: string;
  workspaceLabel: string;
  sandbox: string;
  authMode: string;
  callbackAuth?: CallbackAuth;
}

export interface FeishuCard {
  config: { wide_screen_mode: boolean; update_multi?: boolean };
  header: { title: { tag: 'plain_text'; content: string }; template: string };
  elements: unknown[];
}

const MAX_TEXT_CHARS = 10_000;
const MAX_TOOL_COUNT = 10;
const MAX_TOOL_INPUT_CHARS = 1_200;
const MAX_TOOL_OUTPUT_CHARS = 2_000;

export function buildRunCard(state: RunState, context: RunCardContext): FeishuCard {
  const elements: unknown[] = [
    markdown(
      [
        `**Workspace** ${context.workspaceLabel}`,
        `**Sandbox** ${context.sandbox}`,
        `**Auth** ${context.authMode}`,
        `**Run** ${state.runId}`,
        state.threadId ? `**Thread** ${state.threadId}` : undefined,
      ]
        .filter(Boolean)
        .join('\n'),
    ),
  ];
  const text = state.text.trim();
  if (text) elements.push(markdown(`**Output**\n${truncateMiddle(text, MAX_TEXT_CHARS)}`));
  const omitted = Math.max(0, state.tools.length - MAX_TOOL_COUNT);
  if (omitted > 0) elements.push(markdown(`**Tools** showing latest ${MAX_TOOL_COUNT}, ${omitted} earlier omitted.`));
  for (const tool of state.tools.slice(-MAX_TOOL_COUNT)) {
    elements.push(
      markdown(
        [
          `**${toolStatusLabel(tool)}** ${tool.name}`,
          `Input:\n\`\`\`json\n${truncateEnd(safeJson(tool.input), MAX_TOOL_INPUT_CHARS)}\n\`\`\``,
          tool.output ? `Output:\n\`\`\`\n${truncateEnd(tool.output, MAX_TOOL_OUTPUT_CHARS)}\n\`\`\`` : undefined,
        ]
          .filter(Boolean)
          .join('\n'),
      ),
    );
  }
  if (state.usage) {
    elements.push(
      markdown(
        [
          `**Tokens** input ${state.usage.inputTokens ?? '-'} / output ${state.usage.outputTokens ?? '-'}`,
          state.usage.cachedInputTokens !== undefined ? `Cached input ${state.usage.cachedInputTokens}` : undefined,
          state.usage.reasoningOutputTokens !== undefined ? `Reasoning output ${state.usage.reasoningOutputTokens}` : undefined,
        ]
          .filter(Boolean)
          .join('\n'),
      ),
    );
  }
  if (state.error) elements.push(markdown(`**Error**\n${truncateEnd(state.error, 4_000)}`));
  if (state.status !== 'running') elements.push(markdown(`**State** ${titleFor(state.status)}`));
  if (state.status === 'running' && context.callbackAuth) {
    elements.push({
      tag: 'action',
      actions: [
        {
          tag: 'button',
          text: { tag: 'plain_text', content: 'Stop' },
          type: 'danger',
          value: {
            token: context.callbackAuth.sign({
              runId: state.runId,
              scopeId: context.scopeId,
              chatId: context.chatId,
              operatorOpenId: context.operatorOpenId,
              action: 'stop',
              policyFingerprint: context.policyFingerprint,
              ttlMs: 30 * 60 * 1000,
            }),
          },
        },
      ],
    });
  }
  return {
    config: { wide_screen_mode: true, update_multi: true },
    header: {
      title: { tag: 'plain_text', content: titleFor(state.status) },
      template: templateFor(state.status),
    },
    elements,
  };
}

export function renderMarkdownFallback(state: RunState): string {
  const status = titleFor(state.status);
  const body = state.text.trim() || state.error || '(no output)';
  return `**${status}**\n\n${body}`;
}

function markdown(content: string): unknown {
  return { tag: 'div', text: { tag: 'lark_md', content } };
}

function titleFor(status: RunState['status']): string {
  if (status === 'queued') return 'Codex queued';
  if (status === 'running') return 'Codex running';
  if (status === 'done') return 'Codex done';
  if (status === 'interrupted') return 'Codex stopped';
  if (status === 'timeout') return 'Codex timed out';
  return 'Codex error';
}

function templateFor(status: RunState['status']): string {
  if (status === 'done') return 'green';
  if (status === 'error' || status === 'timeout') return 'red';
  if (status === 'interrupted') return 'orange';
  return 'blue';
}

function renderToolBody(value: string): string {
  return truncateEnd(value, 1200);
}

function toolStatusLabel(tool: RunState['tools'][number]): string {
  if (tool.status === 'running') return 'Running';
  return tool.isError ? 'Failed' : 'Done';
}

function safeJson(value: unknown): string {
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

function truncateEnd(value: string, max: number): string {
  return value.length > max ? `${value.slice(0, max)}...` : value;
}

function truncateMiddle(value: string, max: number): string {
  if (value.length <= max) return value;
  const head = Math.floor(max * 0.35);
  const tail = max - head;
  return `${value.slice(0, head)}\n\n...[truncated]...\n\n${value.slice(-tail)}`;
}
