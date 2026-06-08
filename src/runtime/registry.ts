import { randomBytes } from 'node:crypto';
import { hostname, platform } from 'node:os';
import { join } from 'node:path';
import { bridgePaths } from '../config/paths.js';
import { ensureDir, readJsonFile, writeJsonAtomic } from '../platform/atomic.js';

export interface ProcessRecord {
  id: string;
  pid: number;
  profile: string;
  tenant: string;
  appId: string;
  botName?: string;
  startedAt: number;
  host: string;
  platform: string;
  logPath?: string;
}

interface RegistryFile {
  schemaVersion: 1;
  processes: ProcessRecord[];
}

export class RuntimeRegistry {
  private readonly path: string;

  constructor(home = bridgePaths().home) {
    this.path = join(bridgePaths(home).registryDir, 'processes.json');
  }

  async register(record: Omit<ProcessRecord, 'id' | 'pid' | 'startedAt' | 'host' | 'platform'> & Partial<Pick<ProcessRecord, 'id' | 'pid' | 'startedAt'>>): Promise<ProcessRecord> {
    await ensureDir(join(this.path, '..'));
    const file = await this.read();
    const next: ProcessRecord = {
      id: record.id ?? shortId(),
      pid: record.pid ?? process.pid,
      profile: record.profile,
      tenant: record.tenant,
      appId: record.appId,
      botName: record.botName,
      startedAt: record.startedAt ?? Date.now(),
      host: hostname(),
      platform: platform(),
      logPath: record.logPath,
    };
    file.processes = file.processes.filter((entry) => isAlive(entry.pid) && entry.pid !== next.pid && entry.id !== next.id);
    file.processes.push(next);
    await this.write(file);
    return next;
  }

  async unregister(idOrPid: string | number): Promise<void> {
    const file = await this.read();
    file.processes = file.processes.filter((entry) => entry.id !== String(idOrPid) && entry.pid !== Number(idOrPid));
    await this.write(file);
  }

  async list(): Promise<ProcessRecord[]> {
    const file = await this.read();
    const live = file.processes.filter((entry) => isAlive(entry.pid));
    if (live.length !== file.processes.length) await this.write({ ...file, processes: live });
    return live;
  }

  async find(idOrPid: string | number): Promise<ProcessRecord | undefined> {
    const needle = String(idOrPid);
    return (await this.list()).find((entry) => entry.id === needle || String(entry.pid) === needle);
  }

  async kill(idOrPid: string | number, signal: NodeJS.Signals = 'SIGTERM'): Promise<ProcessRecord | undefined> {
    const entry = await this.find(idOrPid);
    if (!entry) return undefined;
    process.kill(entry.pid, signal);
    return entry;
  }

  private async read(): Promise<RegistryFile> {
    const file = await readJsonFile<RegistryFile>(this.path, { schemaVersion: 1, processes: [] });
    return { schemaVersion: 1, processes: Array.isArray(file.processes) ? file.processes : [] };
  }

  private write(file: RegistryFile): Promise<void> {
    return writeJsonAtomic(this.path, file);
  }
}

export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function shortId(): string {
  return randomBytes(2).toString('hex');
}
