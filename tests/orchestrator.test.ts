import { describe, expect, it } from 'vitest';
import { ProfileStore } from '../src/config/profile-store.js';
import { SecretResolver } from '../src/config/secret-resolver.js';
import { RunOrchestrator } from '../src/runtime/orchestrator.js';
import { SessionCatalog } from '../src/session/catalog.js';
import { SessionStore } from '../src/session/store.js';
import { WorkspaceStore } from '../src/workspace/store.js';
import type { CodexBridgeEvent, CodexRunHandle, CodexRunInput, CodexRunner, RunnerAvailability } from '../src/runner/types.js';
import { deferred, message, tempHome, tempWorkspace } from './helpers.js';

describe('RunOrchestrator', () => {
  it('queues messages while a scope is active', async () => {
    const home = await tempHome();
    const workspace = await tempWorkspace();
    const store = new ProfileStore(home);
    const profile = await store.create({ name: 'p', tenant: 'feishu', appId: 'cli_x', appSecret: 's', codexAuthMode: 'codex-home', workspace });
    const gate = deferred<void>();
    const runner = new BlockingRunner(gate.promise);
    const paths = store.profilePaths('p');
    const orchestrator = new RunOrchestrator({
      profile,
      runner,
      secretResolver: new SecretResolver({ keystore: store.keystore('p') }),
      sessions: new SessionStore(paths.sessions),
      sessionCatalog: new SessionCatalog(paths.sessionCatalog),
      workspaces: new WorkspaceStore(paths.workspaces),
      runId: () => `r${runner.inputs.length + 1}`,
    });
    const first = await orchestrator.submit({
      message: message({ text: 'first' }),
      access: { ok: true, role: 'owner', isAdmin: true, isOwner: true },
      prompt: 'first',
    });
    expect(first.ok).toBe(true);
    const second = await orchestrator.submit({
      message: message({ text: 'second' }),
      access: { ok: true, role: 'owner', isAdmin: true, isOwner: true },
      prompt: 'second',
    });
    expect(second).toEqual({ ok: true, queued: true });
    gate.resolve();
    await waitFor(() => runner.inputs.length === 2);
    expect(runner.inputs.length).toBe(2);
    expect(runner.inputs[1]?.prompt).toContain('second');
  });
});

async function waitFor(predicate: () => boolean, timeoutMs = 1000): Promise<void> {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error('timed out waiting for condition');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

class BlockingRunner implements CodexRunner {
  inputs: CodexRunInput[] = [];
  constructor(private readonly unblock: Promise<void>) {}
  async start(input: CodexRunInput): Promise<CodexRunHandle> {
    this.inputs.push(input);
    return { runId: input.runId, events: this.events(input.runId), stop: async () => undefined };
  }
  async resume(threadId: string, input: CodexRunInput): Promise<CodexRunHandle> {
    this.inputs.push({ ...input, threadId });
    return { runId: input.runId, events: this.events(input.runId), stop: async () => undefined };
  }
  async listThreads() {
    return [];
  }
  async stop() {}
  async checkAvailability(): Promise<RunnerAvailability> {
    return { ok: true, label: 'fake' };
  }
  private async *events(runId: string): AsyncGenerator<CodexBridgeEvent> {
    yield { type: 'thread', threadId: `t-${runId}` };
    await this.unblock;
    yield { type: 'done', reason: 'normal' };
  }
}
