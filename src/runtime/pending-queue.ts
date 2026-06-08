export interface PendingQueueItem<TMessage, TPayload> {
  message: TMessage;
  payload: TPayload;
}

export interface PendingMessageQueueOptions<TMessage, TPayload> {
  debounceMs: number;
  flush: (scopeId: string, items: PendingQueueItem<TMessage, TPayload>[]) => void | Promise<void>;
}

interface PendingScope<TMessage, TPayload> {
  items: PendingQueueItem<TMessage, TPayload>[];
  timer?: ReturnType<typeof setTimeout>;
  blocked: boolean;
}

export class PendingMessageQueue<TMessage, TPayload> {
  private readonly scopes = new Map<string, PendingScope<TMessage, TPayload>>();

  constructor(private readonly options: PendingMessageQueueOptions<TMessage, TPayload>) {}

  push(scopeId: string, item: PendingQueueItem<TMessage, TPayload>): void {
    const scope = this.scope(scopeId);
    scope.items.push(item);
    this.schedule(scopeId, scope);
  }

  block(scopeId: string): void {
    const scope = this.scope(scopeId);
    scope.blocked = true;
    this.clearTimer(scope);
  }

  unblock(scopeId: string): void {
    const scope = this.scopes.get(scopeId);
    if (!scope) return;
    scope.blocked = false;
    this.schedule(scopeId, scope);
  }

  cancel(scopeId: string): number {
    const scope = this.scopes.get(scopeId);
    if (!scope) return 0;
    this.clearTimer(scope);
    const count = scope.items.length;
    this.scopes.delete(scopeId);
    return count;
  }

  snapshot(scopeId?: string): unknown {
    if (scopeId) {
      const scope = this.scopes.get(scopeId);
      return { queued: scope?.items.length ?? 0, blocked: Boolean(scope?.blocked) };
    }
    let queued = 0;
    let blocked = 0;
    for (const scope of this.scopes.values()) {
      queued += scope.items.length;
      if (scope.blocked) blocked += 1;
    }
    return { scopes: this.scopes.size, queued, blocked };
  }

  private scope(scopeId: string): PendingScope<TMessage, TPayload> {
    const existing = this.scopes.get(scopeId);
    if (existing) return existing;
    const next: PendingScope<TMessage, TPayload> = { items: [], blocked: false };
    this.scopes.set(scopeId, next);
    return next;
  }

  private schedule(scopeId: string, scope: PendingScope<TMessage, TPayload>): void {
    this.clearTimer(scope);
    if (scope.blocked || scope.items.length === 0) return;
    scope.timer = setTimeout(() => {
      void this.flushScope(scopeId);
    }, Math.max(0, this.options.debounceMs));
  }

  private async flushScope(scopeId: string): Promise<void> {
    const scope = this.scopes.get(scopeId);
    if (!scope || scope.blocked || scope.items.length === 0) return;
    this.clearTimer(scope);
    const items = scope.items.splice(0);
    this.scopes.delete(scopeId);
    await this.options.flush(scopeId, items);
  }

  private clearTimer(scope: PendingScope<TMessage, TPayload>): void {
    if (!scope.timer) return;
    clearTimeout(scope.timer);
    scope.timer = undefined;
  }
}
