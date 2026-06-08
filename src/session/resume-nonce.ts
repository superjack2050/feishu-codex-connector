import { randomBytes } from 'node:crypto';

interface ResumeNonceEntry {
  key: string;
  expiresAt: number;
}

export class ResumeNonceStore {
  private readonly entries = new Map<string, ResumeNonceEntry>();

  constructor(private readonly now: () => number = Date.now) {}

  issue(key: string, ttlMs = 10 * 60 * 1000): string {
    this.gc();
    const nonce = randomBytes(5).toString('base64url');
    this.entries.set(nonce, { key, expiresAt: this.now() + ttlMs });
    return nonce;
  }

  consume(nonce: string): string | undefined {
    this.gc();
    const entry = this.entries.get(nonce);
    if (!entry) return undefined;
    this.entries.delete(nonce);
    return entry.key;
  }

  private gc(): void {
    const now = this.now();
    for (const [nonce, entry] of this.entries) {
      if (entry.expiresAt <= now) this.entries.delete(nonce);
    }
  }
}
