import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { bootstrapProfile, ensureProfileForRun, runRegistrationWizard } from '../src/bootstrap/wizard.js';
import { ProfileStore } from '../src/config/profile-store.js';
import { tempHome, tempWorkspace } from './helpers.js';

describe('first-run bootstrap wizard', () => {
  it('renders QR through injected renderer and returns PersonalAgent credentials', async () => {
    const qr: string[] = [];
    const app = await runRegistrationWizard({
      renderQr: (url) => qr.push(url),
      log: { log: () => undefined },
      register: async (options) => {
        options.onQRCodeReady({ url: 'https://qr.example/scan', expireIn: 600 });
        return {
          client_id: 'cli_qr',
          client_secret: 'secret_qr',
          user_info: { open_id: 'ou_creator', tenant_brand: 'feishu' },
        };
      },
    });
    expect(qr).toEqual(['https://qr.example/scan']);
    expect(app).toEqual({
      appId: 'cli_qr',
      appSecret: 'secret_qr',
      tenant: 'feishu',
      operatorOpenId: 'ou_creator',
    });
  });

  it('bootstraps profile from explicit app options and writes root config without plaintext secrets', async () => {
    const home = await tempHome();
    const workspace = await tempWorkspace();
    const fakeCodexApiKey = ['sk', 'bootstrap-secret-abcdefghijklmnopqrstuvwxyz'].join('-');
    await bootstrapProfile({
      home,
      profile: 'default',
      tenant: 'feishu',
      appId: 'cli_bootstrap',
      appSecret: 'app-secret-bootstrap',
      workspace,
      codexAuth: 'api-key',
      codexApiKey: fakeCodexApiKey,
    });
    const store = new ProfileStore(home);
    const profile = await store.read('default');
    expect(profile.app.id).toBe('cli_bootstrap');
    const rootRaw = await readFile(store.paths.configFile, 'utf8');
    expect(rootRaw).toContain('"activeProfile": "default"');
    expect(rootRaw).not.toContain('app-secret-bootstrap');
    expect(rootRaw).not.toContain('bootstrap-secret');
  });

  it('bootstraps an explicit missing profile even when another profile is active', async () => {
    const home = await tempHome();
    const workspace = await tempWorkspace();
    await bootstrapProfile({
      home,
      profile: 'default',
      tenant: 'feishu',
      appId: 'cli_default',
      appSecret: 'default-secret',
      workspace,
      codexAuth: 'inherit-user',
    });
    const created = await ensureProfileForRun({
      home,
      profile: 'second',
      tenant: 'feishu',
      appId: 'cli_second',
      appSecret: 'second-secret',
      workspace,
      codexAuth: 'inherit-user',
    });
    const list = await new ProfileStore(home).list();
    expect(created).toBe('second');
    expect(list.map((item) => item.name)).toEqual(['default', 'second']);
  });
});
