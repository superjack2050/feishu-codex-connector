import { createHash } from 'node:crypto';
import { readFile, rm, stat, writeFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { ensureDir } from '../platform/atomic.js';
import type { AgentAttachment } from '../policy/run-policy.js';

export interface CachedMedia {
  path: string;
  hash: string;
  bytes: number;
  mime?: string;
}

export class MediaCache {
  constructor(private readonly root: string) {}

  async putBytes(bytes: Buffer, opts: { name?: string; mime?: string } = {}): Promise<CachedMedia> {
    await ensureDir(this.root);
    const hash = createHash('sha256').update(bytes).digest('base64url');
    const ext = extensionFor(opts.name, opts.mime);
    const path = join(this.root, `${hash}${ext}`);
    await writeFile(path, bytes, { mode: 0o600 });
    return { path, hash, bytes: bytes.length, mime: opts.mime };
  }

  async fromFile(path: string, opts: { mime?: string; kind?: AgentAttachment['kind']; required?: boolean } = {}): Promise<AgentAttachment> {
    const info = await stat(path);
    return { kind: opts.kind ?? (isImage(opts.mime ?? path) ? 'image' : 'file'), path, bytes: info.size, mime: opts.mime, required: opts.required };
  }

  async gc(ttlMs: number, now = Date.now()): Promise<number> {
    const entries = await import('node:fs/promises').then((fs) => fs.readdir(this.root, { withFileTypes: true }).catch(() => []));
    let removed = 0;
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      const path = join(this.root, entry.name);
      const info = await stat(path).catch(() => undefined);
      if (info && now - info.mtimeMs > ttlMs) {
        await rm(path, { force: true });
        removed += 1;
      }
    }
    return removed;
  }
}

export async function hashFile(path: string): Promise<string> {
  return createHash('sha256').update(await readFile(path)).digest('base64url');
}

function extensionFor(name?: string, mime?: string): string {
  const fromName = name ? extname(name) : '';
  if (fromName) return fromName;
  if (mime === 'image/png') return '.png';
  if (mime === 'image/jpeg') return '.jpg';
  if (mime === 'image/webp') return '.webp';
  return '';
}

function isImage(value: string): boolean {
  return value.startsWith('image/') || /\.(png|jpe?g|gif|webp)$/i.test(value);
}
