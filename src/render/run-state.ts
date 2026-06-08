import type { CodexBridgeEvent } from '../runner/types.js';
import { redactSecrets } from './redactor.js';

export interface ToolBlock {
  id: string;
  name: string;
  input: unknown;
  output?: string;
  isError?: boolean;
  status: 'running' | 'done';
}

export interface RunState {
  runId: string;
  status: 'queued' | 'running' | 'done' | 'interrupted' | 'timeout' | 'error';
  text: string;
  tools: ToolBlock[];
  usage?: {
    inputTokens?: number;
    outputTokens?: number;
    cachedInputTokens?: number;
    reasoningOutputTokens?: number;
  };
  error?: string;
  threadId?: string;
}

export function createRunState(runId: string): RunState {
  return { runId, status: 'queued', text: '', tools: [] };
}

export function applyRunEvent(state: RunState, event: CodexBridgeEvent, secrets: readonly string[] = []): RunState {
  const next: RunState = { ...state, tools: state.tools.map((tool) => ({ ...tool })) };
  if (event.type === 'thread') next.threadId = event.threadId;
  if (event.type === 'text') {
    next.status = 'running';
    next.text += redactSecrets(event.delta, secrets);
  }
  if (event.type === 'tool_start') {
    next.status = 'running';
    next.tools.push({ id: event.id, name: event.name, input: event.input, status: 'running' });
  }
  if (event.type === 'tool_end') {
    const tool = next.tools.find((entry) => entry.id === event.id);
    if (tool) {
      tool.status = 'done';
      tool.output = redactSecrets(event.output, secrets);
      tool.isError = event.isError;
    }
  }
  if (event.type === 'usage') next.usage = event;
  if (event.type === 'done') next.status = event.reason === 'normal' ? 'done' : event.reason;
  if (event.type === 'error') {
    next.status = 'error';
    next.error = redactSecrets(event.message, secrets);
  }
  return next;
}
