export type NonceState = 'fresh' | 'used' | 'revoked';

export interface CallbackNonceStore {
  state(nonce: string): NonceState;
  consume(nonce: string): boolean;
  revoke(nonce: string): void;
}

export class MemoryCallbackNonceStore implements CallbackNonceStore {
  private readonly used = new Set<string>();
  private readonly revoked = new Set<string>();

  state(nonce: string): NonceState {
    if (this.revoked.has(nonce)) return 'revoked';
    if (this.used.has(nonce)) return 'used';
    return 'fresh';
  }

  consume(nonce: string): boolean {
    if (this.state(nonce) !== 'fresh') return false;
    this.used.add(nonce);
    return true;
  }

  revoke(nonce: string): void {
    this.revoked.add(nonce);
  }
}
