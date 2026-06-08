import { describe, expect, it } from 'vitest';
import { realpath } from 'node:fs/promises';
import { ProfileStore } from '../src/config/profile-store.js';
import { SecretResolver } from '../src/config/secret-resolver.js';
import { bindBridgeRuntime } from '../src/runtime/bridge-runtime.js';
import { WorkspaceStore } from '../src/workspace/store.js';
import type { BridgeAction, BridgeMessage, BridgeReply, BridgeResource, BridgeResourceData, ChannelGateway } from '../src/gateway/types.js';
import type { CodexBridgeEvent, CodexRunHandle, CodexRunInput, CodexRunner, RunnerAvailability } from '../src/runner/types.js';
import { deferred, message, tempHome, tempWorkspace } from './helpers.js';

describe('bridge runtime binding', () => {
  it('handles a message through runner and card rendering', async () => {
    const home = await tempHome();
    const workspace = await tempWorkspace();
    const store = new ProfileStore(home);
    const profile = await store.create({ name: 'p', tenant: 'feishu', appId: 'cli_x', appSecret: 'app-secret', codexAuthMode: 'codex-home', workspace });
    profile.preferences.debounceMs = 0;
    const gateway = new FakeGateway();
    bindBridgeRuntime({
      profile,
      paths: store.profilePaths('p'),
      gateway,
      runner: new FastRunner(),
      secretResolver: new SecretResolver({ keystore: store.keystore('p') }),
      appSecret: 'app-secret',
      ownerOpenId: 'u1',
    });
    await gateway.emitMessage(message({ actorId: 'u1', text: 'say hi' }));
    await waitFor(() => gateway.replies.some((reply) => JSON.stringify(reply.content).includes('hi')));
    expect(gateway.replies.some((reply) => JSON.stringify(reply.content).includes('Codex running'))).toBe(true);
    expect(gateway.replies.some((reply) => JSON.stringify(reply.content).includes('hi'))).toBe(true);
  });

  it('updates the initial run card when events arrive before send completes', async () => {
    const home = await tempHome();
    const workspace = await tempWorkspace();
    const store = new ProfileStore(home);
    const profile = await store.create({ name: 'p', tenant: 'feishu', appId: 'cli_x', appSecret: 'app-secret', codexAuthMode: 'codex-home', workspace });
    profile.preferences.debounceMs = 0;
    const gateway = new FakeGateway({ messageIds: true, sendDelayMs: 10 });
    bindBridgeRuntime({
      profile,
      paths: store.profilePaths('p'),
      gateway,
      runner: new FastRunner(),
      secretResolver: new SecretResolver({ keystore: store.keystore('p') }),
      appSecret: 'app-secret',
      ownerOpenId: 'u1',
    });

    await gateway.emitMessage(message({ actorId: 'u1', text: 'say hi' }));
    await waitFor(() => gateway.updates.some((update) => JSON.stringify(update.reply.content).includes('Codex done')));

    expect(gateway.sent).toHaveLength(1);
    expect(gateway.updates.length).toBeGreaterThan(0);
    expect(gateway.updates.every((update) => update.messageId === 'm1')).toBe(true);
    const latest = gateway.updates.at(-1);
    expect(JSON.stringify(latest?.reply.content)).toContain('Codex done');
    expect(JSON.stringify(latest?.reply.content)).toContain('hi');
  });

  it('bootstraps first private sender as admin when explicitly enabled', async () => {
    const home = await tempHome();
    const workspace = await tempWorkspace();
    const store = new ProfileStore(home);
    const profile = await store.create({ name: 'p', tenant: 'feishu', appId: 'cli_x', appSecret: 'app-secret', codexAuthMode: 'codex-home', workspace });
    profile.preferences.debounceMs = 0;
    const gateway = new FakeGateway();
    bindBridgeRuntime({
      profile,
      paths: store.profilePaths('p'),
      gateway,
      runner: new FastRunner(),
      secretResolver: new SecretResolver({ keystore: store.keystore('p') }),
      appSecret: 'app-secret',
      bootstrapOwner: true,
      saveProfile: (next) => store.write(next),
    });
    await gateway.emitMessage(message({ actorId: 'first-user', text: '/status' }));
    expect((await store.read('p')).access.admins).toContain('first-user');
  });

  it('merges quick ordinary messages before starting a run', async () => {
    const home = await tempHome();
    const workspace = await tempWorkspace();
    const store = new ProfileStore(home);
    const profile = await store.create({ name: 'p', tenant: 'feishu', appId: 'cli_x', appSecret: 'app-secret', codexAuthMode: 'codex-home', workspace });
    profile.preferences.debounceMs = 15;
    const runner = new FastRunner();
    const gateway = new FakeGateway();
    bindBridgeRuntime({
      profile,
      paths: store.profilePaths('p'),
      gateway,
      runner,
      secretResolver: new SecretResolver({ keystore: store.keystore('p') }),
      appSecret: 'app-secret',
      ownerOpenId: 'u1',
    });

    await gateway.emitMessage(message({ actorId: 'u1', text: 'first', messageId: 'm1' }));
    await gateway.emitMessage(message({ actorId: 'u1', text: 'second', messageId: 'm2' }));
    await waitFor(() => runner.inputs.length === 1);

    expect(runner.inputs).toHaveLength(1);
    expect(runner.inputs[0]?.prompt).toContain('first');
    expect(runner.inputs[0]?.prompt).toContain('second');
  });

  it('holds ordinary messages during an active run and merges them into the next run', async () => {
    const home = await tempHome();
    const workspace = await tempWorkspace();
    const store = new ProfileStore(home);
    const profile = await store.create({ name: 'p', tenant: 'feishu', appId: 'cli_x', appSecret: 'app-secret', codexAuthMode: 'codex-home', workspace });
    profile.preferences.debounceMs = 10;
    const gate = deferred<void>();
    const runner = new BlockingRunner(gate.promise);
    const gateway = new FakeGateway();
    bindBridgeRuntime({
      profile,
      paths: store.profilePaths('p'),
      gateway,
      runner,
      secretResolver: new SecretResolver({ keystore: store.keystore('p') }),
      appSecret: 'app-secret',
      ownerOpenId: 'u1',
    });

    await gateway.emitMessage(message({ actorId: 'u1', text: 'first', messageId: 'm1' }));
    await waitFor(() => runner.inputs.length === 1);
    expect(runner.inputs).toHaveLength(1);

    await gateway.emitMessage(message({ actorId: 'u1', text: 'second', messageId: 'm2' }));
    await gateway.emitMessage(message({ actorId: 'u1', text: 'third', messageId: 'm3' }));
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(runner.inputs).toHaveLength(1);

    gate.resolve();
    await waitFor(() => runner.inputs.length === 2);
    expect(runner.inputs).toHaveLength(2);
    expect(runner.inputs[1]?.prompt).toContain('second');
    expect(runner.inputs[1]?.prompt).toContain('third');
  });

  it('dispatches command card actions through the command router', async () => {
    const home = await tempHome();
    const workspace = await tempWorkspace();
    const nextWorkspace = await tempWorkspace();
    const store = new ProfileStore(home);
    const profile = await store.create({ name: 'p', tenant: 'feishu', appId: 'cli_x', appSecret: 'app-secret', codexAuthMode: 'codex-home', workspace });
    profile.preferences.debounceMs = 0;
    const paths = store.profilePaths('p');
    const gateway = new FakeGateway();
    bindBridgeRuntime({
      profile,
      paths,
      gateway,
      runner: new FastRunner(),
      secretResolver: new SecretResolver({ keystore: store.keystore('p') }),
      appSecret: 'app-secret',
      ownerOpenId: 'u1',
    });
    const workspaces = new WorkspaceStore(paths.workspaces);
    await workspaces.saveAlias('next', nextWorkspace);

    await gateway.emitMessage(message({ actorId: 'u1', text: '/ws list', messageId: 'm-list' }));
    const card = gateway.replies.at(-1)?.content;
    const value = findCommandValue(card, '/ws use next');
    expect(value).toBeTruthy();

    await gateway.emitAction({
      source: 'card',
      token: '',
      value,
      scopeId: 'chat:c1',
      chatId: 'c1',
      messageId: 'card-1',
      operatorOpenId: 'u1',
      raw: {},
      formValues: {},
    });

    expect(await workspaces.cwdFor('chat:c1')).toBe(await realpath(nextWorkspace));
  });

  it('downloads image resources into media cache and passes image paths to Codex', async () => {
    const home = await tempHome();
    const workspace = await tempWorkspace();
    const store = new ProfileStore(home);
    const profile = await store.create({ name: 'p', tenant: 'feishu', appId: 'cli_x', appSecret: 'app-secret', codexAuthMode: 'codex-home', workspace });
    profile.preferences.debounceMs = 0;
    const runner = new FastRunner();
    const gateway = new FakeGateway();
    gateway.resourceData.set('img-key', { bytes: Buffer.from('fake-image'), name: 'photo.png', mime: 'image/png' });
    bindBridgeRuntime({
      profile,
      paths: store.profilePaths('p'),
      gateway,
      runner,
      secretResolver: new SecretResolver({ keystore: store.keystore('p') }),
      appSecret: 'app-secret',
      ownerOpenId: 'u1',
    });

    await gateway.emitMessage(
      message({
        actorId: 'u1',
        text: 'look at this',
        resources: [{ kind: 'image', fileKey: 'img-key', messageId: 'm-img', name: 'photo.png', mime: 'image/png', required: true }],
      }),
    );
    await waitFor(() => runner.inputs.length === 1);

    expect(runner.inputs).toHaveLength(1);
    expect(runner.inputs[0]?.imagePaths).toHaveLength(1);
    expect(runner.inputs[0]?.imagePaths?.[0]).toContain('/media/');
    expect(runner.inputs[0]?.prompt).toContain('photo.png');
    expect(runner.inputs[0]?.prompt).toContain(runner.inputs[0]?.imagePaths?.[0] ?? 'missing');
  });

  it('runs document comments in comment scope and replies as plain comment text', async () => {
    const home = await tempHome();
    const workspace = await tempWorkspace();
    const store = new ProfileStore(home);
    const profile = await store.create({ name: 'p', tenant: 'feishu', appId: 'cli_x', appSecret: 'app-secret', codexAuthMode: 'codex-home', workspace });
    profile.preferences.debounceMs = 0;
    const gateway = new FakeGateway();
    const runner = new FastRunner();
    bindBridgeRuntime({
      profile,
      paths: store.profilePaths('p'),
      gateway,
      runner,
      secretResolver: new SecretResolver({ keystore: store.keystore('p') }),
      appSecret: 'app-secret',
      botOpenId: 'bot',
    });

    await gateway.emitMessage(
      message({
        source: 'comment',
        scopeId: 'comment:doc:comment',
        chatId: undefined,
        commentScopeId: 'comment:doc:comment',
        commentTarget: { fileToken: 'doc-token', fileType: 'docx', commentId: 'comment-id' },
        messageId: 'comment-id',
        actorId: 'u2',
        text: 'answer in comment',
        mentions: [{ id: 'bot', isBot: true }],
      }),
    );
    await waitFor(() => runner.inputs.length === 1 && gateway.replies.some((reply) => reply.mode === 'comment'));

    expect(runner.inputs).toHaveLength(1);
    expect(runner.inputs[0]?.prompt).toContain('answer in comment');
    expect(gateway.replies.at(-1)?.mode).toBe('comment');
    expect(gateway.replies.at(-1)?.content).toContain('hi');
    expect(JSON.stringify(gateway.targets.at(-1))).toContain('doc-token');
  });
});

class FakeGateway implements ChannelGateway {
  replies: BridgeReply[] = [];
  sent: BridgeReply[] = [];
  targets: unknown[] = [];
  updates: { messageId: string; reply: BridgeReply }[] = [];
  resourceData = new Map<string, BridgeResourceData>();
  private messageHandler?: (message: BridgeMessage) => Promise<void> | void;
  private actionHandler?: (action: BridgeAction) => Promise<void> | void;
  private nextId = 1;

  constructor(private readonly options: { messageIds?: boolean; sendDelayMs?: number } = {}) {}

  onMessage(handler: (message: BridgeMessage) => Promise<void> | void): void {
    this.messageHandler = handler;
  }
  onAction(handler: (action: BridgeAction) => Promise<void> | void): void {
    this.actionHandler = handler;
  }
  async emitMessage(message: BridgeMessage): Promise<void> {
    await this.messageHandler?.(message);
  }
  async emitAction(action: BridgeAction): Promise<void> {
    await this.actionHandler?.(action);
  }
  async connect() {}
  async disconnect() {}
  async sendMessage(_target: unknown, reply: BridgeReply) {
    this.targets.push(_target);
    this.replies.push(reply);
    this.sent.push(reply);
    if (this.options.sendDelayMs) await new Promise((resolve) => setTimeout(resolve, this.options.sendDelayMs));
    if (this.options.messageIds) return { messageId: `m${this.nextId++}` };
  }
  async updateMessage(messageId: string, reply: BridgeReply) {
    this.replies.push(reply);
    this.updates.push({ messageId, reply });
  }
  async downloadResource(_message: BridgeMessage, resource: BridgeResource): Promise<BridgeResourceData> {
    const data = resource.fileKey ? this.resourceData.get(resource.fileKey) : undefined;
    if (!data) throw new Error('test resource not found');
    return data;
  }
}

class FastRunner implements CodexRunner {
  inputs: CodexRunInput[] = [];

  async start(input: CodexRunInput): Promise<CodexRunHandle> {
    this.inputs.push(input);
    return { runId: input.runId, events: this.events(), stop: async () => undefined };
  }
  async resume(_threadId: string, input: CodexRunInput): Promise<CodexRunHandle> {
    return this.start(input);
  }
  async listThreads() {
    return [];
  }
  async stop() {}
  async checkAvailability(): Promise<RunnerAvailability> {
    return { ok: true, label: 'fake' };
  }
  private async *events(): AsyncGenerator<CodexBridgeEvent> {
    yield { type: 'thread', threadId: 't1' };
    yield { type: 'text', delta: 'hi' };
    yield { type: 'done', reason: 'normal' };
  }
}

class BlockingRunner implements CodexRunner {
  inputs: CodexRunInput[] = [];

  constructor(private readonly unblock: Promise<void>) {}

  async start(input: CodexRunInput): Promise<CodexRunHandle> {
    this.inputs.push(input);
    return { runId: input.runId, events: this.events(input.runId), stop: async () => undefined };
  }
  async resume(_threadId: string, input: CodexRunInput): Promise<CodexRunHandle> {
    return this.start(input);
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

function findCommandValue(value: unknown, command: string): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const record = value as Record<string, unknown>;
  if (record.command === command) return record;
  for (const child of Object.values(record)) {
    if (Array.isArray(child)) {
      for (const item of child) {
        const found = findCommandValue(item, command);
        if (found) return found;
      }
    } else {
      const found = findCommandValue(child, command);
      if (found) return found;
    }
  }
  return undefined;
}

async function waitFor(predicate: () => boolean, timeoutMs = 1000): Promise<void> {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error('timed out waiting for condition');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}
