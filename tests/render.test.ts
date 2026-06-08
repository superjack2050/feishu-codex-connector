import { describe, expect, it } from 'vitest';
import { CallbackAuth } from '../src/render/callback-auth.js';
import { MemoryCallbackNonceStore } from '../src/render/callback-store.js';
import { applyRunEvent, createRunState } from '../src/render/run-state.js';
import { buildRunCard } from '../src/render/card.js';

describe('rendering and callbacks', () => {
  it('signs callbacks and rejects replay/context mismatch', () => {
    const store = new MemoryCallbackNonceStore();
    const auth = new CallbackAuth([{ version: 1, secret: 'secret' }], store, { now: () => 1000, createNonce: () => 'n1' });
    const token = auth.sign({
      runId: 'r1',
      scopeId: 'chat:c1',
      chatId: 'c1',
      operatorOpenId: 'u1',
      action: 'stop',
      policyFingerprint: 'fp',
      ttlMs: 1000,
    });
    const expected = { runId: 'r1', scopeId: 'chat:c1', chatId: 'c1', operatorOpenId: 'u1', action: 'stop', policyFingerprint: 'fp' };
    expect(auth.verify(token, { ...expected, operatorOpenId: 'u2' }).ok).toBe(false);
    expect(auth.verify(token, expected).ok).toBe(true);
    const replay = auth.verify(token, expected);
    expect(replay.ok).toBe(false);
    if (!replay.ok) expect(replay.reason).toBe('nonce-replay');
  });

  it('redacts secrets from streamed text and renders stop button while running', () => {
    const auth = new CallbackAuth([{ version: 1, secret: 'secret' }], new MemoryCallbackNonceStore());
    let state = createRunState('r1');
    const fakeOpenAiKey = ['sk', 'test-secret-abcdefghijklmnopqrstuvwxyz'].join('-');
    state = applyRunEvent(state, { type: 'text', delta: `key ${fakeOpenAiKey}` });
    expect(state.text).toContain('<redacted>');
    const card = buildRunCard(state, {
      scopeId: 'chat:c1',
      chatId: 'c1',
      operatorOpenId: 'u1',
      policyFingerprint: 'fp',
      workspaceLabel: 'repo',
      sandbox: 'workspace-write',
      authMode: 'api-key',
      callbackAuth: auth,
    });
    expect(JSON.stringify(card)).toContain('Stop');
  });

  it('renders output, tool input/output, and usage in one run card', () => {
    let state = createRunState('r2');
    state = applyRunEvent(state, { type: 'text', delta: 'finished work' });
    state = applyRunEvent(state, { type: 'tool_start', id: 'tool1', name: 'shell', input: { command: 'pwd' } });
    state = applyRunEvent(state, { type: 'tool_end', id: 'tool1', output: '/tmp/repo', isError: false });
    state = applyRunEvent(state, { type: 'usage', inputTokens: 12, outputTokens: 8 });
    state = applyRunEvent(state, { type: 'done', reason: 'normal' });
    const card = buildRunCard(state, {
      scopeId: 'chat:c1',
      chatId: 'c1',
      operatorOpenId: 'u1',
      policyFingerprint: 'fp',
      workspaceLabel: 'repo',
      sandbox: 'workspace-write',
      authMode: 'codex-home',
    });
    const rendered = JSON.stringify(card);
    expect(rendered).toContain('finished work');
    expect(rendered).toContain('shell');
    expect(rendered).toContain('pwd');
    expect(rendered).toContain('/tmp/repo');
    expect(rendered).toContain('input 12 / output 8');
    expect(rendered).toContain('Codex done');
  });
});
