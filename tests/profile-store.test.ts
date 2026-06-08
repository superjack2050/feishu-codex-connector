import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { ProfileStore } from '../src/config/profile-store.js';
import { SecretResolver } from '../src/config/secret-resolver.js';
import { tempHome, tempWorkspace } from './helpers.js';

describe('ProfileStore', () => {
  it('stores app and Codex API secrets outside normal config', async () => {
    const home = await tempHome();
    const workspace = await tempWorkspace();
    const store = new ProfileStore(home);
    const fakeCodexApiKey = ['sk', 'test-secret-value-1234567890'].join('-');
    const profile = await store.create({
      name: 'default',
      tenant: 'feishu',
      appId: 'cli_abcdef123456',
      appSecret: 'app-secret-value',
      codexAuthMode: 'api-key',
      codexApiKey: fakeCodexApiKey,
      workspace,
    });

    const configRaw = await readFile(store.profilePaths('default').config, 'utf8');
    expect(configRaw).not.toContain('app-secret-value');
    expect(configRaw).not.toContain('sk-test-secret-value');
    expect(profile.codex.auth.mode).toBe('api-key');

    const resolver = new SecretResolver({ keystore: store.keystore('default') });
    expect(await resolver.resolve(profile.app.secret)).toBe('app-secret-value');
    expect(profile.codex.auth.mode === 'api-key' && profile.codex.auth.apiKey ? await resolver.resolve(profile.codex.auth.apiKey) : '').toContain(['sk', 'test-secret'].join('-'));

    const exported = JSON.stringify(await store.export('default'));
    expect(exported).toContain('redacted');
    expect(exported).not.toContain('test-secret-value');
  });

  it('lists and switches active profiles', async () => {
    const home = await tempHome();
    const store = new ProfileStore(home);
    await store.create({ name: 'a', tenant: 'feishu', appId: 'cli_a', appSecret: 'a', codexAuthMode: 'codex-home' });
    await store.create({ name: 'b', tenant: 'lark', appId: 'cli_b', appSecret: 'b', codexAuthMode: 'inherit-user' });
    await store.use('a');
    const list = await store.list();
    expect(list.map((item) => item.name)).toEqual(['a', 'b']);
    expect(list.find((item) => item.name === 'a')?.active).toBe(true);
  });
});
