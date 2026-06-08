import { readJsonFile, writeJsonAtomic } from '../platform/atomic.js';

interface WorkspaceFile {
  schemaVersion: 1;
  currentByScope: Record<string, string>;
  aliases: Record<string, string>;
}

export class WorkspaceStore {
  constructor(private readonly path: string) {}

  async cwdFor(scopeId: string): Promise<string | undefined> {
    const file = await this.read();
    return file.currentByScope[scopeId];
  }

  async setCwd(scopeId: string, cwd: string): Promise<void> {
    const file = await this.read();
    file.currentByScope[scopeId] = cwd;
    await this.write(file);
  }

  async clearCwd(scopeId: string): Promise<void> {
    const file = await this.read();
    delete file.currentByScope[scopeId];
    await this.write(file);
  }

  async saveAlias(name: string, cwd: string): Promise<void> {
    const file = await this.read();
    file.aliases[name] = cwd;
    await this.write(file);
  }

  async removeAlias(name: string): Promise<void> {
    const file = await this.read();
    delete file.aliases[name];
    await this.write(file);
  }

  async alias(name: string): Promise<string | undefined> {
    return (await this.read()).aliases[name];
  }

  async aliases(): Promise<Record<string, string>> {
    return { ...(await this.read()).aliases };
  }

  private async read(): Promise<WorkspaceFile> {
    const file = await readJsonFile<WorkspaceFile>(this.path, { schemaVersion: 1, currentByScope: {}, aliases: {} });
    return {
      schemaVersion: 1,
      currentByScope: file.currentByScope ?? {},
      aliases: file.aliases ?? {},
    };
  }

  private write(file: WorkspaceFile): Promise<void> {
    return writeJsonAtomic(this.path, file);
  }
}
