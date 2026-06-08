import { readJsonFile, writeJsonAtomic } from '../platform/atomic.js';

interface SessionRecord {
  threadId?: string;
  cwdRealpath?: string;
  idleTimeoutMinutes?: number;
  updatedAt: number;
}

export class SessionStore {
  constructor(private readonly path: string, private readonly now: () => number = Date.now) {}

  async get(scopeId: string): Promise<SessionRecord | undefined> {
    return (await this.read())[scopeId];
  }

  async set(scopeId: string, threadId: string, cwdRealpath: string): Promise<void> {
    const store = await this.read();
    store[scopeId] = { ...store[scopeId], threadId, cwdRealpath, updatedAt: this.now() };
    await writeJsonAtomic(this.path, store);
  }

  async setTimeout(scopeId: string, minutes: number | undefined): Promise<void> {
    const store = await this.read();
    const current = store[scopeId] ?? { updatedAt: this.now() };
    if (minutes === undefined) delete current.idleTimeoutMinutes;
    else current.idleTimeoutMinutes = minutes;
    current.updatedAt = this.now();
    store[scopeId] = current;
    await writeJsonAtomic(this.path, store);
  }

  async clear(scopeId: string): Promise<void> {
    const store = await this.read();
    delete store[scopeId];
    await writeJsonAtomic(this.path, store);
  }

  private read(): Promise<Record<string, SessionRecord>> {
    return readJsonFile<Record<string, SessionRecord>>(this.path, {});
  }
}
