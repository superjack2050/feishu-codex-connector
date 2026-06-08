import { createHash } from 'node:crypto';
import { readdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { FeishuCliConfig, ProfileConfig } from '../config/schema.js';
import { ensureDir } from '../platform/atomic.js';

export interface LarkCliProjection {
  preset: FeishuCliConfig['identityPreset'];
  env: Record<string, string>;
  configDigest: string;
  health: 'disabled' | 'app' | 'user-ready' | 'missing-config';
}

export async function projectLarkCliIdentity(profile: ProfileConfig): Promise<LarkCliProjection> {
  const preset = profile.feishuCli.identityPreset;
  if (!profile.feishuCli.enabled || preset === 'disabled') {
    return { preset: 'disabled', env: {}, configDigest: 'disabled', health: 'disabled' };
  }
  await ensureDir(profile.feishuCli.configDir);
  const digest = await digestDirectory(profile.feishuCli.configDir);
  const env = {
    LARKSUITE_CLI_CONFIG_DIR: profile.feishuCli.configDir,
    FEISHU_CODEX_LARK_CLI_PRESET: preset,
  };
  return {
    preset,
    env,
    configDigest: digest,
    health: preset === 'user-default' && digest === emptyDigest() ? 'missing-config' : preset === 'user-default' ? 'user-ready' : 'app',
  };
}

async function digestDirectory(dir: string): Promise<string> {
  const hash = createHash('sha256');
  const files = await collectFiles(dir);
  if (files.length === 0) return emptyDigest();
  for (const file of files) {
    hash.update(file.slice(dir.length));
    hash.update(await readFile(file));
  }
  return hash.digest('base64url');
}

function emptyDigest(): string {
  return createHash('sha256').update('').digest('base64url');
}

async function collectFiles(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  const files: string[] = [];
  for (const entry of entries) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await collectFiles(path)));
    } else if (entry.isFile()) {
      const info = await stat(path);
      if (info.size <= 1024 * 1024) files.push(path);
    }
  }
  return files.sort();
}
