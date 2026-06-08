import { mkdtemp, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { BridgeMessage } from '../src/gateway/types.js';

export async function tempHome(): Promise<string> {
  return mkdtemp(join(tmpdir(), 'feishu-codex-test-'));
}

export async function tempWorkspace(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'feishu-codex-ws-'));
  await mkdir(join(root, 'src'));
  return root;
}

export function message(overrides: Partial<BridgeMessage> = {}): BridgeMessage {
  return {
    source: 'im',
    scopeId: 'chat:c1',
    chatId: 'c1',
    messageId: 'm1',
    actorId: 'u1',
    actorType: 'user',
    chatType: 'private',
    text: 'hello',
    mentions: [],
    resources: [],
    raw: {},
    ...overrides,
  };
}

export function deferred<T = void>(): { promise: Promise<T>; resolve: (value: T) => void; reject: (error: unknown) => void } {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}
