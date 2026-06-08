import { describe, expect, it } from 'vitest';
import type { ThreadEvent } from '@openai/codex-sdk';
import { SdkEventTranslator } from '../src/runner/sdk-translator.js';

describe('SdkEventTranslator', () => {
  it('translates thread, text deltas, tool events, usage, and done', () => {
    const translator = new SdkEventTranslator();
    expect(translator.translate({ type: 'thread.started', thread_id: 't1' })).toEqual([{ type: 'thread', threadId: 't1' }]);
    expect(
      translator.translate({
        type: 'item.completed',
        item: { id: 'm1', type: 'agent_message', text: 'hello' },
      } as ThreadEvent),
    ).toEqual([{ type: 'text', delta: 'hello' }]);
    expect(
      translator.translate({
        type: 'item.completed',
        item: { id: 'm1', type: 'agent_message', text: 'hello world' },
      } as ThreadEvent),
    ).toEqual([{ type: 'text', delta: ' world' }]);
    expect(
      translator.translate({
        type: 'item.started',
        item: { id: 'cmd1', type: 'command_execution', command: 'pnpm test', aggregated_output: '', status: 'in_progress' },
      } as ThreadEvent)[0]?.type,
    ).toBe('tool_start');
    expect(
      translator.translate({
        type: 'turn.completed',
        usage: { input_tokens: 1, cached_input_tokens: 0, output_tokens: 2, reasoning_output_tokens: 0 },
      }),
    ).toEqual([
      { type: 'usage', inputTokens: 1, cachedInputTokens: 0, outputTokens: 2, reasoningOutputTokens: 0 },
      { type: 'done', reason: 'normal' },
    ]);
  });
});
