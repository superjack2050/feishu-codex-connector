import { registerApp } from '@larksuiteoapi/node-sdk';
import qrcode from 'qrcode-terminal';
import QRCode from 'qrcode';
import { mkdir, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { homedir } from 'node:os';
import * as p from '@clack/prompts';
import type { CodexAuthMode, Tenant } from '../config/schema.js';
import { ProfileStore } from '../config/profile-store.js';
import { resolveWorkspace } from '../policy/workspace.js';

export interface RegistrationResult {
  appId: string;
  appSecret: string;
  tenant: Tenant;
  operatorOpenId?: string;
}

interface RegisterAppResultLike {
  client_id: string;
  client_secret: string;
  user_info?: {
    open_id?: string;
    tenant_brand?: Tenant;
  };
}

export interface BootstrapRunOptions {
  profile?: string;
  tenant?: Tenant;
  appId?: string;
  appSecret?: string;
  workspace?: string;
  codexAuth?: CodexAuthMode;
  codexApiKey?: string;
  codexPath?: string;
  home?: string;
}

export interface RegistrationWizardOptions {
  register?: typeof registerApp;
  renderQr?: (url: string) => void;
  qrImagePath?: string;
  log?: Pick<Console, 'log'>;
}

export async function runRegistrationWizard(options: RegistrationWizardOptions = {}): Promise<RegistrationResult> {
  const register = options.register ?? registerApp;
  const log = options.log ?? console;
  log.log('\n未检测到 Feishu/Lark 应用配置，进入扫码创建向导。\n');
  const result = (await register({
    source: 'feishu-codex-connector',
    appPreset: {
      name: '{user} PersonalAgent',
      desc: 'Personal Codex agent controlled from Feishu/Lark.',
    },
    onQRCodeReady: (info) => {
      log.log('请用飞书 App 扫描以下二维码，选择或创建 PersonalAgent 应用：\n');
      if (options.renderQr) options.renderQr(info.url);
      else qrcode.generate(info.url, { small: true });
      if (options.qrImagePath) {
        void QRCode.toFile(options.qrImagePath, info.url, { type: 'png', width: 640, margin: 2 })
          .then(() => log.log(`\n二维码图片已保存：${options.qrImagePath}`))
          .catch((error: unknown) => log.log(`\n二维码图片保存失败：${error instanceof Error ? error.message : String(error)}`));
      }
      const minutes = Math.max(1, Math.round(info.expireIn / 60));
      log.log(`\n二维码有效期：约 ${minutes} 分钟`);
      log.log(`也可以直接在浏览器打开：${info.url}\n`);
    },
    onStatusChange: (info) => {
      if (info.status === 'domain_switched') log.log('识别到 Lark 国际版租户，已切换到 larksuite.com 域名。');
      if (info.status === 'slow_down') log.log('轮询速度过快，已自动降速。');
    },
  })) as RegisterAppResultLike;
  const tenant = result.user_info?.tenant_brand ?? 'feishu';
  log.log('\n✓ 应用创建成功');
  log.log(`  App ID:  ${result.client_id}`);
  log.log(`  Tenant:  ${tenant}`);
  if (result.user_info?.open_id) log.log(`  Creator: ${result.user_info.open_id}`);
  log.log('\n初始化 agent: Codex（本项目为 Codex-only connector）\n');
  return {
    appId: result.client_id,
    appSecret: result.client_secret,
    tenant,
    operatorOpenId: result.user_info?.open_id,
  };
}

export async function ensureProfileForRun(options: BootstrapRunOptions = {}): Promise<string> {
  const store = new ProfileStore(options.home);
  if (options.profile) {
    try {
      await store.read(options.profile);
      return options.profile;
    } catch (error) {
      if (!isProfileMissingError(error)) throw error;
      return bootstrapProfile(options);
    }
  }
  const existing = await store.activeProfile();
  if (existing) return existing;
  const list = await store.list();
  if (list.length > 0) {
    const selected = options.profile ?? list[0]?.name;
    if (selected) {
      await store.use(selected);
      return selected;
    }
  }
  if (!isInteractiveTerminal() && !options.appId) {
    throw new Error(
      '当前没有配置，非交互模式无法完成扫码创建应用。请先在终端运行 `feishu-codex run` 完成首次初始化，或传入 --app-id 和 --app-secret。',
    );
  }
  return bootstrapProfile(options);
}

function isProfileMissingError(error: unknown): boolean {
  return error instanceof Error && /profile not found|no active profile|ENOENT/i.test(error.message);
}

export async function bootstrapProfile(options: BootstrapRunOptions = {}): Promise<string> {
  const store = new ProfileStore(options.home);
  const profileName = options.profile ?? 'default';
  const app = options.appId
    ? await appFromExplicitOptions(options)
    : await runRegistrationWizard({ qrImagePath: join(store.paths.home, 'registration-qr.png') });
  const workspace = await resolveBootstrapWorkspace(options.workspace, profileName, store.paths.home);
  const auth = await resolveBootstrapCodexAuth(options);
  await store.create({
    name: profileName,
    tenant: app.tenant,
    appId: app.appId,
    appSecret: app.appSecret,
    codexAuthMode: auth.mode,
    codexApiKey: auth.apiKey,
    workspace,
    codexPath: options.codexPath,
    setActive: true,
  });
  const profile = await store.read(profileName);
  if (app.operatorOpenId) {
    profile.access.admins = [app.operatorOpenId];
    profile.access.allowedUsers = [app.operatorOpenId];
    await store.write(profile);
  }
  console.log(`✓ 配置已写入 ${store.paths.configFile}`);
  console.log(`✓ profile 已初始化: ${profileName}`);
  return profileName;
}

async function appFromExplicitOptions(options: BootstrapRunOptions): Promise<RegistrationResult> {
  const appId = options.appId;
  if (!appId) throw new Error('appId is required');
  let appSecret = options.appSecret;
  if (!appSecret) {
    if (!isInteractiveTerminal()) throw new Error(`非交互模式缺少 App Secret: ${appId}`);
    const value = await p.password({ message: `输入 ${appId} 的 App Secret` });
    if (p.isCancel(value)) throw new Error('已取消');
    appSecret = String(value);
  }
  return {
    appId,
    appSecret,
    tenant: options.tenant ?? 'feishu',
  };
}

async function resolveBootstrapWorkspace(workspace: string | undefined, profile: string, home: string): Promise<string> {
  if (workspace) {
    const resolved = await resolveWorkspace(workspace);
    if (!resolved.ok) throw new Error(resolved.userVisible);
    return resolved.cwdRealpath;
  }
  const managed = join(home, 'workspaces', profile, 'default');
  await mkdir(managed, { recursive: true, mode: 0o700 });
  return realpath(managed);
}

async function resolveBootstrapCodexAuth(options: BootstrapRunOptions): Promise<{ mode: CodexAuthMode; apiKey?: string }> {
  if (options.codexAuth === 'api-key') {
    const apiKey = options.codexApiKey ?? process.env.OPENAI_API_KEY;
    if (!apiKey) {
      if (!isInteractiveTerminal()) throw new Error('api-key 模式需要 --codex-api-key 或 OPENAI_API_KEY');
      const value = await p.password({ message: '输入 OpenAI API key' });
      if (p.isCancel(value)) throw new Error('已取消');
      return { mode: 'api-key', apiKey: String(value) };
    }
    return { mode: 'api-key', apiKey };
  }
  if (options.codexAuth === 'codex-home' || options.codexAuth === 'inherit-user') {
    return { mode: options.codexAuth };
  }
  if (process.env.OPENAI_API_KEY) return { mode: 'api-key', apiKey: process.env.OPENAI_API_KEY };
  if (await hasLocalCodexState()) return { mode: 'inherit-user' };
  if (!isInteractiveTerminal()) return { mode: 'codex-home' };
  const selected = await p.select({
    message: '选择 Codex 认证方式',
    options: [
      { value: 'inherit-user', label: 'inherit-user', hint: '复用本机 Codex 登录状态' },
      { value: 'api-key', label: 'api-key', hint: '输入 OpenAI API key，适合后台远程运行' },
      { value: 'codex-home', label: 'codex-home', hint: '使用 profile-local Codex home' },
    ],
  });
  if (p.isCancel(selected)) throw new Error('已取消');
  if (selected === 'api-key') return resolveBootstrapCodexAuth({ ...options, codexAuth: 'api-key' });
  return { mode: selected as CodexAuthMode };
}

async function hasLocalCodexState(): Promise<boolean> {
  try {
    await realpath(join(homedir(), '.codex'));
    return true;
  } catch {
    return false;
  }
}

function isInteractiveTerminal(): boolean {
  return Boolean(process.stdin.isTTY && process.stdout.isTTY);
}
