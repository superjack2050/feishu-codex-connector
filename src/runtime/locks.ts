import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { bridgePaths } from '../config/paths.js';
import { ensureDir } from '../platform/atomic.js';

export class RuntimeLock {
  private locked = false;

  constructor(private readonly path: string) {}

  async acquire(): Promise<void> {
    await ensureDir(join(this.path, '..'));
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        await mkdir(this.path, { mode: 0o700 });
        await writeFile(join(this.path, 'pid'), String(process.pid), { mode: 0o600 });
        this.locked = true;
        return;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'EEXIST' && attempt === 0 && (await this.isStale())) {
          await rm(this.path, { recursive: true, force: true });
          continue;
        }
        if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
          throw new Error(`runtime lock already held: ${this.path}`);
        }
        throw error;
      }
    }
  }

  async release(): Promise<void> {
    if (!this.locked) return;
    await rm(this.path, { recursive: true, force: true });
    this.locked = false;
  }

  private async isStale(): Promise<boolean> {
    try {
      const pid = Number((await readFile(join(this.path, 'pid'), 'utf8')).trim());
      if (!Number.isInteger(pid) || pid <= 0) return true;
      try {
        process.kill(pid, 0);
        return false;
      } catch {
        return true;
      }
    } catch {
      return true;
    }
  }
}

export function profileLock(profile: string, home = bridgePaths().home): RuntimeLock {
  return new RuntimeLock(join(bridgePaths(home).registryDir, 'locks', `profile-${profile}.lock`));
}

export function appLock(appId: string, home = bridgePaths().home): RuntimeLock {
  return new RuntimeLock(join(bridgePaths(home).registryDir, 'locks', `app-${appId}.lock`));
}
