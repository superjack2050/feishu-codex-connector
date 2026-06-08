import { describe, expect, it } from 'vitest';
import { realpath } from 'node:fs/promises';
import { ProfileStore } from '../src/config/profile-store.js';
import { SessionCatalog } from '../src/session/catalog.js';
import { ResumeNonceStore } from '../src/session/resume-nonce.js';
import { SessionStore } from '../src/session/store.js';
import { WorkspaceStore } from '../src/workspace/store.js';
import { routeCommand } from '../src/commands/router.js';
import type { CodexRunner } from '../src/runner/types.js';
import { message, tempHome, tempWorkspace } from './helpers.js';

describe('commands', () => {
  it('gates admin commands and changes workspace for admins', async () => {
    const home = await tempHome();
    const workspace = await tempWorkspace();
    const store = new ProfileStore(home);
    const profile = await store.create({ name: 'p', tenant: 'feishu', appId: 'cli_x', appSecret: 's', codexAuthMode: 'codex-home' });
    const paths = store.profilePaths('p');
    const base = {
      profile,
      sessions: new SessionStore(paths.sessions),
      sessionCatalog: new SessionCatalog(paths.sessionCatalog),
      workspaces: new WorkspaceStore(paths.workspaces),
      runner: fakeRunner,
      stopScope: async () => false,
      queueSnapshot: () => ({}),
      saveProfile: async () => undefined,
    };
    const denied = await routeCommand({
      ...base,
      access: { ok: true, role: 'allowed-user', isAdmin: false, isOwner: false },
      message: message({ text: `/cd ${workspace}` }),
    });
    expect(denied.handled && denied.reply?.content).toContain('limited');
    const ok = await routeCommand({
      ...base,
      access: { ok: true, role: 'owner', isAdmin: true, isOwner: true },
      message: message({ text: `/cd ${workspace}` }),
    });
    expect(ok.handled && ok.reply?.content).toContain('Workspace switched');
    expect(await base.workspaces.cwdFor('chat:c1')).toBe(await realpath(workspace));
  });

  it('renders help, status, and workspace list as interactive cards', async () => {
    const home = await tempHome();
    const workspace = await tempWorkspace();
    const store = new ProfileStore(home);
    const profile = await store.create({ name: 'p', tenant: 'feishu', appId: 'cli_x', appSecret: 's', codexAuthMode: 'codex-home', workspace });
    const paths = store.profilePaths('p');
    const base = {
      profile,
      access: { ok: true, role: 'owner', isAdmin: true, isOwner: true } as const,
      sessions: new SessionStore(paths.sessions),
      sessionCatalog: new SessionCatalog(paths.sessionCatalog),
      workspaces: new WorkspaceStore(paths.workspaces),
      runner: fakeRunner,
      stopScope: async () => false,
      queueSnapshot: () => ({}),
      saveProfile: async () => undefined,
    };
    await base.workspaces.saveAlias('main', workspace);

    for (const text of ['/help', '/status', '/ws list']) {
      const result = await routeCommand({ ...base, message: message({ text }) });
      expect(result.handled && result.reply?.mode).toBe('card');
      expect(JSON.stringify(result.handled && result.reply?.content)).toContain('feishu-codex');
      expect(result.handled && (result.reply?.content as { config?: unknown }).config).toBeTruthy();
    }
  });

  it('adds explicit workspace aliases and stores scope timeout overrides', async () => {
    const home = await tempHome();
    const workspace = await tempWorkspace();
    const store = new ProfileStore(home);
    const profile = await store.create({ name: 'p', tenant: 'feishu', appId: 'cli_x', appSecret: 's', codexAuthMode: 'codex-home' });
    const paths = store.profilePaths('p');
    const sessions = new SessionStore(paths.sessions);
    const workspaces = new WorkspaceStore(paths.workspaces);
    const base = {
      profile,
      access: { ok: true, role: 'owner', isAdmin: true, isOwner: true } as const,
      sessions,
      sessionCatalog: new SessionCatalog(paths.sessionCatalog),
      workspaces,
      runner: fakeRunner,
      stopScope: async () => false,
      queueSnapshot: () => ({}),
      saveProfile: async () => undefined,
    };

    const add = await routeCommand({ ...base, message: message({ text: `/ws add main ${workspace}` }) });
    expect(add.handled && add.reply?.content).toContain('Saved workspace main');
    expect(await workspaces.alias('main')).toBe(await realpath(workspace));

    const timeout = await routeCommand({ ...base, message: message({ text: '/timeout 7' }) });
    expect(timeout.handled && timeout.reply?.content).toContain('7');
    expect((await sessions.get('chat:c1'))?.idleTimeoutMinutes).toBe(7);
  });

  it('renders and applies config form submissions', async () => {
    const home = await tempHome();
    const workspace = await tempWorkspace();
    const store = new ProfileStore(home);
    const profile = await store.create({ name: 'p', tenant: 'feishu', appId: 'cli_x', appSecret: 's', codexAuthMode: 'codex-home', workspace });
    const paths = store.profilePaths('p');
    const base = {
      profile,
      access: { ok: true, role: 'owner', isAdmin: true, isOwner: true } as const,
      sessions: new SessionStore(paths.sessions),
      sessionCatalog: new SessionCatalog(paths.sessionCatalog),
      workspaces: new WorkspaceStore(paths.workspaces),
      runner: fakeRunner,
      stopScope: async () => false,
      queueSnapshot: () => ({}),
      saveProfile: async (next: typeof profile) => store.write(next),
    };

    const card = await routeCommand({ ...base, message: message({ text: '/config' }) });
    expect(card.handled && card.reply?.mode).toBe('card');

    const submit = await routeCommand({
      ...base,
      formValues: { replyMode: 'text', showToolCalls: 'false', maxConcurrency: '3', networkAccess: 'true' },
      message: message({ text: '/config submit' }),
    });
    expect(submit.handled && submit.reply?.content).toContain('Config updated');
    const saved = await store.read('p');
    expect(saved.preferences.replyMode).toBe('text');
    expect(saved.preferences.maxConcurrency).toBe(3);
    expect(saved.permissions.networkAccess).toBe(true);
  });

  it('lists resume candidates and restores a nonce', async () => {
    const home = await tempHome();
    const workspace = await tempWorkspace();
    const store = new ProfileStore(home);
    const profile = await store.create({ name: 'p', tenant: 'feishu', appId: 'cli_x', appSecret: 's', codexAuthMode: 'codex-home', workspace });
    const paths = store.profilePaths('p');
    const catalog = new SessionCatalog(paths.sessionCatalog);
    const cwdRealpath = await realpath(workspace);
    await catalog.upsertActive({ scopeId: 'chat:c1', cwdRealpath, policyFingerprint: 'fp', codexThreadId: 'thread-1' });
    await catalog.archiveScope('chat:c1');
    const resumeNonces = new ResumeNonceStore();
    const sessions = new SessionStore(paths.sessions);
    const base = {
      profile,
      access: { ok: true, role: 'owner', isAdmin: true, isOwner: true } as const,
      sessions,
      sessionCatalog: catalog,
      workspaces: new WorkspaceStore(paths.workspaces),
      runner: fakeRunner,
      stopScope: async () => false,
      queueSnapshot: () => ({}),
      resumeNonces,
    };
    const listed = await routeCommand({ ...base, message: message({ text: '/resume' }) });
    const content = String(listed.handled && listed.reply?.content);
    const nonce = content.match(/\/resume use ([A-Za-z0-9_-]+)/)?.[1];
    expect(nonce).toBeTruthy();
    const restored = await routeCommand({ ...base, message: message({ text: `/resume use ${nonce}` }) });
    expect(restored.handled && restored.reply?.content).toContain('Resumed thread thread-1');
    expect((await sessions.get('chat:c1'))?.threadId).toBe('thread-1');
  });

  it('creates a new group through the gateway', async () => {
    const home = await tempHome();
    const workspace = await tempWorkspace();
    const store = new ProfileStore(home);
    const profile = await store.create({ name: 'p', tenant: 'feishu', appId: 'cli_x', appSecret: 's', codexAuthMode: 'codex-home', workspace });
    const paths = store.profilePaths('p');
    const workspaces = new WorkspaceStore(paths.workspaces);
    const sent: unknown[] = [];
    const result = await routeCommand({
      profile,
      access: { ok: true, role: 'owner', isAdmin: true, isOwner: true },
      message: message({ text: '/new group Test Group' }),
      sessions: new SessionStore(paths.sessions),
      sessionCatalog: new SessionCatalog(paths.sessionCatalog),
      workspaces,
      runner: fakeRunner,
      stopScope: async () => false,
      queueSnapshot: () => ({}),
      gateway: {
        connect: async () => undefined,
        disconnect: async () => undefined,
        sendMessage: async (_target, reply) => {
          sent.push(reply);
        },
        createGroupChat: async () => ({ chatId: 'new-chat', name: 'Test Group' }),
      },
    });
    expect(result.handled && result.reply?.content).toContain('Created group Test Group');
    expect(await workspaces.cwdFor('chat:new-chat')).toBe(workspace);
    expect(sent.length).toBe(1);
  });

  it('invites all joined groups when the gateway can list them', async () => {
    const home = await tempHome();
    const store = new ProfileStore(home);
    const profile = await store.create({ name: 'p', tenant: 'feishu', appId: 'cli_x', appSecret: 's', codexAuthMode: 'codex-home' });
    const paths = store.profilePaths('p');
    const result = await routeCommand({
      profile,
      access: { ok: true, role: 'owner', isAdmin: true, isOwner: true },
      message: message({ text: '/invite all group' }),
      sessions: new SessionStore(paths.sessions),
      sessionCatalog: new SessionCatalog(paths.sessionCatalog),
      workspaces: new WorkspaceStore(paths.workspaces),
      runner: fakeRunner,
      stopScope: async () => false,
      queueSnapshot: () => ({}),
      saveProfile: async (next) => store.write(next),
      gateway: {
        connect: async () => undefined,
        disconnect: async () => undefined,
        sendMessage: async () => undefined,
        listJoinedChats: async () => [{ chatId: 'chat-a', name: 'A' }],
      },
    });
    expect(result.handled && result.reply?.content).toContain('Added 1 groups');
    expect((await store.read('p')).access.allowedChats).toContain('chat-a');
  });
});

const fakeRunner: CodexRunner = {
  start: async () => ({ runId: 'r', events: (async function* () {})(), stop: async () => undefined }),
  resume: async () => ({ runId: 'r', events: (async function* () {})(), stop: async () => undefined }),
  listThreads: async () => [],
  stop: async () => undefined,
  checkAvailability: async () => ({ ok: true, label: 'fake' }),
};
