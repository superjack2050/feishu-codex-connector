import type { ThreadEvent, ThreadItem, Usage } from '@openai/codex-sdk';
import type { CodexBridgeEvent } from './types.js';

export class SdkEventTranslator {
  private readonly textByItem = new Map<string, string>();

  translate(event: ThreadEvent): CodexBridgeEvent[] {
    if (event.type === 'thread.started') return [{ type: 'thread', threadId: event.thread_id }];
    if (event.type === 'turn.completed') {
      return [usageEvent(event.usage), { type: 'done', reason: 'normal' }];
    }
    if (event.type === 'turn.failed') {
      return [{ type: 'error', message: event.error.message }];
    }
    if (event.type === 'error') return [{ type: 'error', message: event.message }];
    if (event.type === 'item.started') return this.itemStarted(event.item);
    if (event.type === 'item.updated') return this.itemUpdated(event.item);
    if (event.type === 'item.completed') return this.itemCompleted(event.item);
    return [];
  }

  private itemStarted(item: ThreadItem): CodexBridgeEvent[] {
    if (item.type === 'command_execution') {
      return [{ type: 'tool_start', id: item.id, name: 'shell', input: { command: item.command } }];
    }
    if (item.type === 'mcp_tool_call') {
      return [{ type: 'tool_start', id: item.id, name: `${item.server}.${item.tool}`, input: item.arguments }];
    }
    if (item.type === 'web_search') {
      return [{ type: 'tool_start', id: item.id, name: 'web_search', input: { query: item.query } }];
    }
    if (item.type === 'file_change') {
      return [{ type: 'tool_start', id: item.id, name: 'file_change', input: item.changes }];
    }
    if (item.type === 'todo_list') {
      return [{ type: 'tool_start', id: item.id, name: 'todo_list', input: item.items }];
    }
    return this.textDelta(item);
  }

  private itemUpdated(item: ThreadItem): CodexBridgeEvent[] {
    if (item.type === 'command_execution' && item.status === 'completed') {
      return [{ type: 'tool_end', id: item.id, output: item.aggregated_output, isError: false }];
    }
    return this.textDelta(item);
  }

  private itemCompleted(item: ThreadItem): CodexBridgeEvent[] {
    if (item.type === 'command_execution') {
      return [{ type: 'tool_end', id: item.id, output: item.aggregated_output, isError: item.status === 'failed' || (item.exit_code ?? 0) !== 0 }];
    }
    if (item.type === 'mcp_tool_call') {
      return [
        {
          type: 'tool_end',
          id: item.id,
          output: item.error?.message ?? JSON.stringify(item.result ?? {}),
          isError: item.status === 'failed',
        },
      ];
    }
    if (item.type === 'file_change') {
      return [{ type: 'tool_end', id: item.id, output: JSON.stringify(item.changes), isError: item.status === 'failed' }];
    }
    if (item.type === 'web_search' || item.type === 'todo_list') {
      return [{ type: 'tool_end', id: item.id, output: JSON.stringify(item), isError: false }];
    }
    if (item.type === 'error') return [{ type: 'error', message: item.message }];
    return this.textDelta(item);
  }

  private textDelta(item: ThreadItem): CodexBridgeEvent[] {
    if (item.type !== 'agent_message') return [];
    const previous = this.textByItem.get(item.id) ?? '';
    const delta = item.text.startsWith(previous) ? item.text.slice(previous.length) : item.text;
    this.textByItem.set(item.id, item.text);
    return delta ? [{ type: 'text', delta }] : [];
  }
}

function usageEvent(usage: Usage): CodexBridgeEvent {
  return {
    type: 'usage',
    inputTokens: usage.input_tokens,
    outputTokens: usage.output_tokens,
    cachedInputTokens: usage.cached_input_tokens,
    reasoningOutputTokens: usage.reasoning_output_tokens,
  };
}
