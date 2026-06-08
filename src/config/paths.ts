import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';

export const DEFAULT_HOME_DIR = '~/.feishu-codex';

export interface BridgePaths {
  home: string;
  configFile: string;
  activeProfileFile: string;
  registryDir: string;
  profilesDir: string;
}

export interface ProfilePaths {
  root: string;
  config: string;
  sessions: string;
  sessionCatalog: string;
  workspaces: string;
  mediaDir: string;
  logsDir: string;
  secretsKey: string;
  secretsStore: string;
  codexHome: string;
  feishuCliDir: string;
}

export function expandTilde(path: string, home = homedir()): string {
  if (path === '~') return home;
  if (path.startsWith(`~${sep}`) || path.startsWith('~/')) {
    return join(home, path.slice(2));
  }
  return path;
}

export function getBridgeHome(env: NodeJS.ProcessEnv = process.env): string {
  return resolve(expandTilde(env.FEISHU_CODEX_HOME || DEFAULT_HOME_DIR));
}

export function bridgePaths(home = getBridgeHome()): BridgePaths {
  return {
    home,
    configFile: join(home, 'config.json'),
    activeProfileFile: join(home, 'active-profile'),
    registryDir: join(home, 'registry'),
    profilesDir: join(home, 'profiles'),
  };
}

export function profilePaths(profile: string, home = getBridgeHome()): ProfilePaths {
  const root = join(bridgePaths(home).profilesDir, profile);
  return {
    root,
    config: join(root, 'config.json'),
    sessions: join(root, 'sessions.json'),
    sessionCatalog: join(root, 'session-catalog.json'),
    workspaces: join(root, 'workspaces.json'),
    mediaDir: join(root, 'media'),
    logsDir: join(root, 'logs'),
    secretsKey: join(root, 'secrets.key'),
    secretsStore: join(root, 'secrets.enc'),
    codexHome: join(root, 'codex-home'),
    feishuCliDir: join(root, 'feishu-cli'),
  };
}

export function parentDir(path: string): string {
  return dirname(path);
}

export function tempRoot(): string {
  return resolve(tmpdir());
}
