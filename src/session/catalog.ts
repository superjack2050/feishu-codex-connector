import { readJsonFile, writeJsonAtomic } from '../platform/atomic.js';

export interface SessionCatalogEntry {
  key: string;
  scopeId: string;
  cwdRealpath: string;
  policyFingerprint: string;
  codexThreadId: string;
  status: 'active' | 'archived';
  updatedAt: number;
  summary?: string;
}

interface CatalogFile {
  schemaVersion: 1;
  entries: SessionCatalogEntry[];
}

export class SessionCatalog {
  constructor(private readonly path: string, private readonly now: () => number = Date.now) {}

  async activeFor(input: Pick<SessionCatalogEntry, 'scopeId' | 'cwdRealpath' | 'policyFingerprint'>): Promise<SessionCatalogEntry | undefined> {
    const file = await this.read();
    return file.entries.find(
      (entry) =>
        entry.status === 'active' &&
        entry.scopeId === input.scopeId &&
        entry.cwdRealpath === input.cwdRealpath &&
        entry.policyFingerprint === input.policyFingerprint,
    );
  }

  async upsertActive(input: Omit<SessionCatalogEntry, 'key' | 'status' | 'updatedAt'>): Promise<SessionCatalogEntry> {
    const file = await this.read();
    const key = catalogKey(input.scopeId, input.cwdRealpath, input.policyFingerprint);
    for (const entry of file.entries) {
      if (entry.scopeId === input.scopeId && entry.cwdRealpath === input.cwdRealpath && entry.policyFingerprint !== input.policyFingerprint) {
        entry.status = 'archived';
      }
    }
    const existing = file.entries.find((entry) => entry.key === key);
    const next: SessionCatalogEntry = {
      ...input,
      key,
      status: 'active',
      updatedAt: this.now(),
    };
    if (existing) Object.assign(existing, next);
    else file.entries.push(next);
    await this.write(file);
    return next;
  }

  async archiveScope(scopeId: string): Promise<void> {
    const file = await this.read();
    for (const entry of file.entries) {
      if (entry.scopeId === scopeId && entry.status === 'active') {
        entry.status = 'archived';
        entry.updatedAt = this.now();
      }
    }
    await this.write(file);
  }

  async recentCompatible(input: Pick<SessionCatalogEntry, 'scopeId' | 'cwdRealpath' | 'policyFingerprint'>, limit = 5): Promise<SessionCatalogEntry[]> {
    const file = await this.read();
    return file.entries
      .filter(
        (entry) =>
          entry.scopeId === input.scopeId &&
          entry.cwdRealpath === input.cwdRealpath &&
          entry.policyFingerprint === input.policyFingerprint,
      )
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, limit);
  }

  async recentForScopeWorkspace(scopeId: string, cwdRealpath: string, limit = 10): Promise<SessionCatalogEntry[]> {
    const file = await this.read();
    return file.entries
      .filter((entry) => entry.scopeId === scopeId && entry.cwdRealpath === cwdRealpath)
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, limit);
  }

  async byKey(key: string): Promise<SessionCatalogEntry | undefined> {
    return (await this.read()).entries.find((entry) => entry.key === key);
  }

  async restoreActive(key: string): Promise<SessionCatalogEntry | undefined> {
    const file = await this.read();
    const target = file.entries.find((entry) => entry.key === key);
    if (!target) return undefined;
    for (const entry of file.entries) {
      if (entry.scopeId === target.scopeId && entry.cwdRealpath === target.cwdRealpath) entry.status = 'archived';
    }
    target.status = 'active';
    target.updatedAt = this.now();
    await this.write(file);
    return target;
  }

  private async read(): Promise<CatalogFile> {
    const file = await readJsonFile<CatalogFile>(this.path, { schemaVersion: 1, entries: [] });
    return {
      schemaVersion: 1,
      entries: Array.isArray(file.entries) ? file.entries : [],
    };
  }

  private async write(file: CatalogFile): Promise<void> {
    await writeJsonAtomic(this.path, file);
  }
}

export function catalogKey(scopeId: string, cwdRealpath: string, policyFingerprint: string): string {
  return `${scopeId}\u0000${cwdRealpath}\u0000${policyFingerprint}`;
}
