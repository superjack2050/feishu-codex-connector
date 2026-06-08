import { randomUUID } from 'node:crypto';
import type { ProfileConfig } from '../config/schema.js';
import { SecretResolver } from '../config/secret-resolver.js';
import type { BridgeMessage } from '../gateway/types.js';
import type { AccessDecision } from '../policy/access.js';
import type { AgentAttachment } from '../policy/run-policy.js';
import type { CodexBridgeEvent, CodexRunHandle, CodexRunner } from '../runner/types.js';
import type { SessionCatalog } from '../session/catalog.js';
import type { SessionStore } from '../session/store.js';
import type { WorkspaceStore } from '../workspace/store.js';
import { ProcessPool } from './process-pool.js';
import { startRun, type StartRunResult } from './run-flow.js';

export interface OrchestratorInput {
  profile: ProfileConfig;
  runner: CodexRunner;
  secretResolver: SecretResolver;
  sessions: SessionStore;
  sessionCatalog: SessionCatalog;
  workspaces: WorkspaceStore;
  pool?: ProcessPool;
  runId?: () => string;
  onEvent?: (scopeId: string, event: CodexBridgeEvent) => void | Promise<void>;
}

export interface SubmitInput {
  message: BridgeMessage;
  access: AccessDecision;
  prompt: string;
  attachments?: AgentAttachment[];
}

interface ScopeState {
  active?: CodexRunHandle;
  queued: SubmitInput[];
}

export class RunOrchestrator {
  private readonly scopes = new Map<string, ScopeState>();
  private readonly pool: ProcessPool;
  private readonly runId: () => string;

  constructor(private readonly input: OrchestratorInput) {
    this.pool = input.pool ?? new ProcessPool(input.profile.preferences.maxConcurrency);
    this.runId = input.runId ?? (() => `run_${randomUUID().slice(0, 8)}`);
  }

  snapshot(scopeId?: string): unknown {
    if (scopeId) {
      const state = this.scopes.get(scopeId);
      return { active: Boolean(state?.active), queued: state?.queued.length ?? 0, pool: this.pool.snapshot() };
    }
    return { scopes: this.scopes.size, pool: this.pool.snapshot() };
  }

  isActive(scopeId: string): boolean {
    return Boolean(this.scopes.get(scopeId)?.active);
  }

  async submit(input: SubmitInput): Promise<StartRunResult | { ok: true; queued: true }> {
    const state = this.state(input.message.scopeId);
    if (state.active) {
      state.queued.push(input);
      return { ok: true, queued: true };
    }
    return this.startInScope(input);
  }

  async stop(scopeId: string): Promise<boolean> {
    const state = this.scopes.get(scopeId);
    if (!state?.active) return false;
    await state.active.stop();
    return true;
  }

  private async startInScope(input: SubmitInput): Promise<StartRunResult> {
    const state = this.state(input.message.scopeId);
    const release = await this.pool.acquire();
    try {
      const result = await startRun({
        profile: this.input.profile,
        runner: this.input.runner,
        secretResolver: this.input.secretResolver,
        sessions: this.input.sessions,
        sessionCatalog: this.input.sessionCatalog,
        workspaces: this.input.workspaces,
        message: input.message,
        access: input.access,
        prompt: input.prompt,
        attachments: input.attachments ?? [],
        runId: this.runId(),
        onEvent: async (event) => {
          await this.input.onEvent?.(input.message.scopeId, event);
          if (event.type === 'done' || event.type === 'error') {
            state.active = undefined;
            release();
            const queued = state.queued.splice(0);
            if (queued.length) {
              const next = combineQueued(queued);
              void this.startInScope(next);
            }
          }
        },
      });
      if (result.ok) {
        state.active = result.handle;
      } else {
        release();
      }
      return result;
    } catch (error) {
      release();
      throw error;
    }
  }

  private state(scopeId: string): ScopeState {
    const existing = this.scopes.get(scopeId);
    if (existing) return existing;
    const next = { queued: [] };
    this.scopes.set(scopeId, next);
    return next;
  }
}

function combineQueued(items: SubmitInput[]): SubmitInput {
  const first = items[0];
  return {
    ...first,
    prompt: items.map((item) => item.prompt).join('\n\n'),
    attachments: items.flatMap((item) => item.attachments ?? []),
  };
}
