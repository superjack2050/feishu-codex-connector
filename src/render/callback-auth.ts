import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { CallbackNonceStore } from './callback-store.js';

export interface CallbackKey {
  version: number;
  secret: string;
  retired?: boolean;
}

export interface CallbackSignInput {
  runId: string;
  scopeId: string;
  chatId: string;
  operatorOpenId: string;
  action: string;
  policyFingerprint: string;
  ttlMs: number;
}

export interface CallbackVerifyExpected {
  runId: string;
  scopeId: string;
  chatId: string;
  operatorOpenId: string;
  action: string;
  policyFingerprint: string;
}

export interface CallbackPayload {
  r: string;
  s: string;
  c: string;
  o: string;
  a: string;
  exp: number;
  fp: string;
  n: string;
  kv: number;
}

export type CallbackVerifyResult =
  | { ok: true; payload: CallbackPayload }
  | { ok: false; reason: 'malformed' | 'unknown-key' | 'bad-signature' | 'expired' | 'context-mismatch' | 'nonce-replay' | 'nonce-revoked' };

const PREFIX = 'feishu_codex_cb.v1';

export class CallbackAuth {
  private readonly keys: CallbackKey[];
  private readonly now: () => number;
  private readonly createNonce: () => string;

  constructor(
    keys: CallbackKey[],
    private readonly nonceStore: CallbackNonceStore,
    opts: { now?: () => number; createNonce?: () => string } = {},
  ) {
    if (keys.length === 0) throw new Error('at least one callback key is required');
    this.keys = [...keys].sort((a, b) => a.version - b.version);
    this.now = opts.now ?? Date.now;
    this.createNonce = opts.createNonce ?? (() => randomBytes(16).toString('base64url'));
  }

  sign(input: CallbackSignInput): string {
    const key = this.signingKey();
    const payload: CallbackPayload = {
      r: input.runId,
      s: input.scopeId,
      c: input.chatId,
      o: input.operatorOpenId,
      a: input.action,
      exp: this.now() + input.ttlMs,
      fp: input.policyFingerprint,
      n: this.createNonce(),
      kv: key.version,
    };
    const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
    return `${PREFIX}.${encoded}.${mac(encoded, key.secret)}`;
  }

  verify(token: string, expected: CallbackVerifyExpected): CallbackVerifyResult {
    const parts = token.split('.');
    if (parts.length !== 4 || `${parts[0]}.${parts[1]}` !== PREFIX) return { ok: false, reason: 'malformed' };
    const payload = decode(parts[2]);
    if (!payload) return { ok: false, reason: 'malformed' };
    const key = this.keys.find((entry) => entry.version === payload.kv);
    if (!key) return { ok: false, reason: 'unknown-key' };
    if (!safeEqual(parts[3], mac(parts[2], key.secret))) return { ok: false, reason: 'bad-signature' };
    if (payload.exp <= this.now()) return { ok: false, reason: 'expired' };
    if (!matches(payload, expected)) return { ok: false, reason: 'context-mismatch' };
    const nonceState = this.nonceStore.state(payload.n);
    if (nonceState === 'revoked') return { ok: false, reason: 'nonce-revoked' };
    if (nonceState === 'used') return { ok: false, reason: 'nonce-replay' };
    if (!this.nonceStore.consume(payload.n)) return { ok: false, reason: 'nonce-replay' };
    return { ok: true, payload };
  }

  private signingKey(): CallbackKey {
    const key = this.keys.filter((entry) => !entry.retired).at(-1);
    if (!key) throw new Error('no active callback key');
    return key;
  }
}

function decode(encoded: string): CallbackPayload | undefined {
  try {
    const raw = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as Partial<CallbackPayload>;
    if (
      typeof raw.r === 'string' &&
      typeof raw.s === 'string' &&
      typeof raw.c === 'string' &&
      typeof raw.o === 'string' &&
      typeof raw.a === 'string' &&
      typeof raw.exp === 'number' &&
      typeof raw.fp === 'string' &&
      typeof raw.n === 'string' &&
      typeof raw.kv === 'number'
    ) {
      return raw as CallbackPayload;
    }
  } catch {
    return undefined;
  }
  return undefined;
}

function mac(payload: string, secret: string): string {
  return createHmac('sha256', secret).update(payload).digest('base64url');
}

function safeEqual(actual: string, expected: string): boolean {
  const a = Buffer.from(actual);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

function matches(payload: CallbackPayload, expected: CallbackVerifyExpected): boolean {
  return (
    payload.r === expected.runId &&
    payload.s === expected.scopeId &&
    payload.c === expected.chatId &&
    payload.o === expected.operatorOpenId &&
    payload.a === expected.action &&
    payload.fp === expected.policyFingerprint
  );
}
