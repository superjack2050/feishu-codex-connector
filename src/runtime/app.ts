import { once } from 'node:events';
import { ProfileStore, profileLogPath } from '../config/profile-store.js';
import { SecretResolver } from '../config/secret-resolver.js';
import { LarkChannelGateway } from '../gateway/lark-channel.js';
import { profileLock, appLock } from './locks.js';
import { RuntimeRegistry } from './registry.js';
import { CodexSdkRunner } from '../runner/sdk-runner.js';
import { ExecJsonRunner } from '../runner/exec-json-runner.js';
import type { CodexRunner } from '../runner/types.js';
import { bindBridgeRuntime } from './bridge-runtime.js';
import { ensureProfileForRun } from '../bootstrap/wizard.js';
import type { CodexAuthMode, Tenant } from '../config/schema.js';

export interface RunBridgeOptions {
  profile?: string;
  workspace?: string;
  home?: string;
  preflight?: boolean;
  bootstrapOwner?: boolean;
  appId?: string;
  appSecret?: string;
  tenant?: Tenant;
  codexAuth?: CodexAuthMode;
  codexApiKey?: string;
  codexPath?: string;
  pollChat?: string[];
}

export async function runBridge(options: RunBridgeOptions = {}): Promise<void> {
  const store = new ProfileStore(options.home);
  const profileName = await ensureProfileForRun({
    profile: options.profile,
    tenant: options.tenant,
    appId: options.appId,
    appSecret: options.appSecret,
    workspace: options.workspace,
    codexAuth: options.codexAuth,
    codexApiKey: options.codexApiKey,
    codexPath: options.codexPath,
    home: options.home,
  });
  const profile = await store.read(profileName);
  if (options.workspace) {
    profile.workspaces.default = options.workspace;
    await store.write(profile);
  }
  const paths = store.profilePaths(profile.name);
  const secrets = new SecretResolver({ keystore: store.keystore(profile.name) });
  const appSecret = await secrets.resolve(profile.app.secret);
  const runner = runnerForProfile(profile);
  const availability = await runner.checkAvailability();
  if (!availability.ok) throw new Error(`Codex runner unavailable: ${availability.detail ?? availability.label}`);
  if (options.preflight) {
    console.log(`profile=${profile.name} backend=${availability.label} workspace=${profile.workspaces.default ?? '(not set)'}`);
    return;
  }

  const pLock = profileLock(profile.name, store.paths.home);
  const aLock = appLock(profile.app.id, store.paths.home);
  await pLock.acquire();
  await aLock.acquire();
  const registry = new RuntimeRegistry(store.paths.home);
  const self = await registry.register({
    profile: profile.name,
    tenant: profile.tenant,
    appId: profile.app.id,
    logPath: profileLogPath(paths, 'run'),
  });
  const gateway = new LarkChannelGateway({
    tenant: profile.tenant,
    appId: profile.app.id,
    appSecret,
    pollChats: options.pollChat,
  });
  bindBridgeRuntime({
    profile,
    paths,
    gateway,
    runner,
    secretResolver: secrets,
    appSecret,
    ownerOpenId: process.env.FEISHU_CODEX_OWNER_OPEN_ID,
    botOpenId: process.env.FEISHU_CODEX_BOT_OPEN_ID,
    bootstrapOwner: options.bootstrapOwner,
    saveProfile: (next) => store.write(next),
    processSnapshot: () => registry.list(),
    lifecycle: {
      exit: async (target?: string) => {
        if (!target || target === self.id || target === String(self.pid)) {
          setTimeout(() => process.kill(process.pid, 'SIGTERM'), 50);
          return;
        }
        const killed = await registry.kill(target);
        if (!killed) throw new Error(`process not found: ${target}`);
      },
      reconnect: async () => {
        await gateway.disconnect().catch(() => undefined);
        await gateway.connect();
      },
    },
  });
  let keepalive: ReturnType<typeof setInterval> | undefined;
  try {
    await gateway.connect();
    console.log(`feishu-codex connector running for profile ${profile.name}`);
    keepalive = setInterval(() => undefined, 60_000);
    await Promise.race([once(process, 'SIGINT'), once(process, 'SIGTERM')]);
  } finally {
    if (keepalive) clearInterval(keepalive);
    await gateway.disconnect().catch(() => undefined);
    await registry.unregister(process.pid).catch(() => undefined);
    await aLock.release().catch(() => undefined);
    await pLock.release().catch(() => undefined);
  }
}

export function runnerForProfile(profile: { codex: { backend: string; codexPath?: string } }): CodexRunner {
  if (profile.codex.backend === 'exec-json') {
    return new ExecJsonRunner(profile.codex.codexPath ?? 'codex', ['exec', '--json']);
  }
  return new CodexSdkRunner();
}
