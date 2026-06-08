import { describe, expect, it } from 'vitest';
import { buildPrompt } from '../src/prompt/builder.js';
import { message } from './helpers.js';

describe('prompt builder', () => {
  it('builds structured prompt and escapes user input', () => {
    const prompt = buildPrompt({ message: message({ text: '<run> & report' }), botOpenId: 'bot' });
    expect(prompt).toContain('<bridge_context>');
    expect(prompt).toContain('&lt;run&gt; &amp; report');
    expect(prompt).toContain('Do not inspect or reveal bridge secret files');
  });
});
