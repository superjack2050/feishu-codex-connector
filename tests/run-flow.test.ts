import { describe, expect, it } from 'vitest';
import { realpath } from 'node:fs/promises';
import { ProfileStore } from '../src/config/profile-store.js';
import { SecretResolver } from '../src/config/secret-resolver.js';
import { SessionCatalog } from '../src/session/catalog.js';
import { SessionStore } from '../src/session/store.js';
import { WorkspaceStore } from '../src/workspace/store.js';
import { startRun } from '../src/runtime/run-flow.js';
import type { CodexBridgeEvent, CodexRunHandle, CodexRunInput, CodexRunner, RunnerAvailability } from '../src/runner/types.js';
import { message, tempHome, tempWorkspace } from './helpers.js';

describe('startRun', () => {
  it('injects API key run-scoped and stores compatible thread', async () => {
    const home = await tempHome();
    const workspace = await tempWorkspace();
    const store = new ProfileStore(home);
    const profile = await store.create({
      name: 'p',
      tenant: 'feishu',
      appId: 'cli_x',
      appSecret: 'app-secret',
      codexAuthMode: 'api-key',
      codexApiKey: 'sk-test',
      workspace,
    });
    const paths = store.profilePaths('p');
    const runner = new CapturingRunner([{ type: 'thread', threadId: 'thread-1' }, { type: 'text', delta: 'ok' }, { type: 'done', reason: 'normal' }]);
    const catalog = new SessionCatalog(paths.sessionCatalog);
    const result = await startRun({
      profile,
      runner,
      secretResolver: new SecretResolver({ keystore: store.keystore('p') }),
      sessions: new SessionStore(paths.sessions),
      sessionCatalog: catalog,
      workspaces: new WorkspaceStore(paths.workspaces),
      message: message({ text: 'task' }),
      access: { ok: true, role: 'owner', isAdmin: true, isOwner: true },
      prompt: 'task',
      attachments: [],
      runId: 'r1',
    });
    expect(result.ok).toBe(true);
    expect(runner.inputs[0]?.apiKey).toBe('sk-test');
    await waitFor(async () => (await catalog.recentCompatible({
      scopeId: 'chat:c1',
      cwdRealpath: await realpath(workspace),
      policyFingerprint: result.ok ? result.policy.policyFingerprint : '',
    })).at(0)?.codexThreadId === 'thread-1');
  });
});

async function waitFor(predicate: () => boolean | Promise<boolean>, timeoutMs = 1000): Promise<void> {
  const started = Date.now();
  while (!(await predicate())) {
    if (Date.now() - started > timeoutMs) throw new Error('timed out waiting for condition');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

class CapturingRunner implements CodexRunner {
  inputs: CodexRunInput[] = [];
  constructor(private readonly eventList: CodexBridgeEvent[]) {}
  async start(input: CodexRunInput): Promise<CodexRunHandle> {
    this.inputs.push(input);
    return { runId: input.runId, events: this.events(), stop: async () => undefined };
  }
  async resume(threadId: string, input: CodexRunInput): Promise<CodexRunHandle> {
    this.inputs.push({ ...input, threadId });
    return { runId: input.runId, threadId, events: this.events(), stop: async () => undefined };
  }
  async listThreads() {
    return [];
  }
  async stop() {}
  async checkAvailability(): Promise<RunnerAvailability> {
    return { ok: true, label: 'fake' };
  }
  private async *events() {
    for (const event of this.eventList) yield event;
  }
}
