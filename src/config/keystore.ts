import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { readFile, writeFile, chmod } from 'node:fs/promises';
import { dirname } from 'node:path';
import { ensureDir, readJsonFile, writeJsonAtomic } from '../platform/atomic.js';
import type { ProfilePaths } from './paths.js';

interface EncryptedStore {
  version: 1;
  iv: string;
  tag: string;
  ciphertext: string;
}

type PlainStore = Record<string, string>;

export class LocalKeystore {
  constructor(private readonly paths: Pick<ProfilePaths, 'secretsKey' | 'secretsStore'>) {}

  async set(id: string, value: string): Promise<void> {
    const store = await this.readPlain();
    store[id] = value;
    await this.writePlain(store);
  }

  async get(id: string): Promise<string | undefined> {
    return (await this.readPlain())[id];
  }

  async delete(id: string): Promise<void> {
    const store = await this.readPlain();
    delete store[id];
    await this.writePlain(store);
  }

  async export(includeSecrets = false): Promise<Record<string, string>> {
    const store = await this.readPlain();
    if (includeSecrets) return store;
    return Object.fromEntries(Object.keys(store).map((id) => [id, '<redacted>']));
  }

  private async key(): Promise<Buffer> {
    try {
      const raw = await readFile(this.paths.secretsKey);
      if (raw.length !== 32) throw new Error('invalid keystore key length');
      return raw;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      await ensureDir(dirname(this.paths.secretsKey));
      const key = randomBytes(32);
      await writeFile(this.paths.secretsKey, key, { mode: 0o600 });
      await chmod(this.paths.secretsKey, 0o600).catch(() => undefined);
      return key;
    }
  }

  private async readPlain(): Promise<PlainStore> {
    const encrypted = await readJsonFile<EncryptedStore | null>(this.paths.secretsStore, null);
    if (!encrypted) return {};
    const key = await this.key();
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(encrypted.iv, 'base64url'));
    decipher.setAuthTag(Buffer.from(encrypted.tag, 'base64url'));
    const plain = Buffer.concat([
      decipher.update(Buffer.from(encrypted.ciphertext, 'base64url')),
      decipher.final(),
    ]);
    return JSON.parse(plain.toString('utf8')) as PlainStore;
  }

  private async writePlain(store: PlainStore): Promise<void> {
    const key = await this.key();
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    const ciphertext = Buffer.concat([cipher.update(JSON.stringify(store), 'utf8'), cipher.final()]);
    const encrypted: EncryptedStore = {
      version: 1,
      iv: iv.toString('base64url'),
      tag: cipher.getAuthTag().toString('base64url'),
      ciphertext: ciphertext.toString('base64url'),
    };
    await writeJsonAtomic(this.paths.secretsStore, encrypted);
  }
}
