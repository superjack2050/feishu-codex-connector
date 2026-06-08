import { homedir } from 'node:os';
import { describe, expect, it } from 'vitest';
import { createDefaultProfileConfig } from '../src/config/schema.js';
import { evaluateAccess } from '../src/policy/access.js';
import { evaluateRunPolicy } from '../src/policy/run-policy.js';
import { resolveWorkspace } from '../src/policy/workspace.js';
import { message, tempWorkspace } from './helpers.js';

describe('policy', () => {
  it('rejects broad and relative workspaces', async () => {
    expect((await resolveWorkspace('relative/path')).ok).toBe(false);
    const home = await resolveWorkspace(homedir());
    expect(home.ok).toBe(false);
    if (!home.ok) expect(home.reason).toBe('broad-cwd');
  });

  it('accepts a project workspace', async () => {
    const workspace = await tempWorkspace();
    const result = await resolveWorkspace(workspace);
    expect(result.ok).toBe(true);
  });

  it('enforces private and group access rules', () => {
    const profile = profileForPolicy();
    expect(evaluateAccess({ profile, message: message({ actorId: 'unknown' }), ownerOpenId: 'owner' }).ok).toBe(false);
    expect(evaluateAccess({ profile, message: message({ actorId: 'owner' }), ownerOpenId: 'owner' }).role).toBe('owner');
    profile.access.allowedChats.push('g1');
    const groupNoMention = message({ chatId: 'g1', scopeId: 'chat:g1', chatType: 'group', mentions: [] });
    expect(evaluateAccess({ profile, message: groupNoMention, ownerOpenId: 'owner', botOpenId: 'bot' }).reason).toBe('mention-required');
    const groupMention = message({ chatId: 'g1', scopeId: 'chat:g1', chatType: 'group', mentions: [{ id: 'bot', isBot: true }] });
    expect(evaluateAccess({ profile, message: groupMention, ownerOpenId: 'owner', botOpenId: 'bot' }).ok).toBe(true);
  });

  it('allows full access for API-key profiles when permissions allow it', async () => {
    const profile = profileForPolicy();
    profile.permissions.defaultAccess = 'full';
    profile.permissions.maxAccess = 'full';
    const decision = evaluateRunPolicy({
      profile,
      scopeId: 'chat:c1',
      message: message({ chatType: 'private' }),
      access: { ok: true, role: 'owner', isAdmin: true, isOwner: true },
      cwdRealpath: await tempWorkspace(),
      prompt: 'do work',
      attachments: [],
    });
    expect(decision.ok).toBe(true);
    if (decision.ok) expect(decision.sandbox).toBe('danger-full-access');
  });

  it('changes fingerprint when auth mode changes', async () => {
    const profile = profileForPolicy();
    const cwd = await tempWorkspace();
    const base = evaluateRunPolicy({
      profile,
      scopeId: 'chat:c1',
      message: message(),
      access: { ok: true, role: 'owner', isAdmin: true, isOwner: true },
      cwdRealpath: cwd,
      prompt: 'do work',
      attachments: [],
    });
    profile.codex.auth = { mode: 'codex-home' };
    const changed = evaluateRunPolicy({
      profile,
      scopeId: 'chat:c1',
      message: message(),
      access: { ok: true, role: 'owner', isAdmin: true, isOwner: true },
      cwdRealpath: cwd,
      prompt: 'do work',
      attachments: [],
    });
    expect(base.ok && changed.ok && base.policyFingerprint !== changed.policyFingerprint).toBe(true);
  });
});

function profileForPolicy() {
  return createDefaultProfileConfig({
    name: 'p',
    tenant: 'feishu',
    appId: 'cli_x',
    appSecret: { source: 'keystore', id: 'app' },
    codexAuth: { mode: 'api-key', apiKey: { source: 'keystore', id: 'key' } },
  });
}
