import type { CodexSandboxMode } from '../config/schema.js';

export interface ApprovalRequest {
  id: string;
  runId: string;
  scopeId: string;
  cwd: string;
  sandbox: string;
  action: string;
  command?: string;
  riskSummary?: string;
}

export type CodexBridgeEvent =
  | { type: 'thread'; threadId: string }
  | { type: 'text'; delta: string }
  | { type: 'tool_start'; id: string; name: string; input: unknown }
  | { type: 'tool_end'; id: string; output: string; isError: boolean }
  | { type: 'usage'; inputTokens?: number; outputTokens?: number; cachedInputTokens?: number; reasoningOutputTokens?: number }
  | { type: 'approval_request'; request: ApprovalRequest }
  | { type: 'done'; reason: 'normal' | 'interrupted' | 'timeout' }
  | { type: 'error'; message: string };

export interface CodexRunInput {
  runId: string;
  prompt: string;
  cwdRealpath: string;
  threadId?: string;
  sandbox: CodexSandboxMode;
  networkAccess: boolean;
  imagePaths?: string[];
  env?: Record<string, string>;
  apiKey?: string;
  baseUrl?: string;
  codexHome?: string;
  codexPath?: string;
  config?: Record<string, unknown>;
  idleTimeoutMs?: number;
}

export interface CodexThreadListInput {
  cwdRealpath?: string;
}

export interface CodexThreadSummary {
  threadId: string;
  updatedAt?: number;
  summary?: string;
}

export interface RunnerAvailability {
  ok: boolean;
  label: string;
  detail?: string;
}

export interface CodexRunHandle {
  runId: string;
  threadId?: string;
  events: AsyncIterable<CodexBridgeEvent>;
  stop(): Promise<void>;
}

export interface CodexRunner {
  start(input: CodexRunInput): Promise<CodexRunHandle>;
  resume(threadId: string, input: CodexRunInput): Promise<CodexRunHandle>;
  listThreads(input: CodexThreadListInput): Promise<CodexThreadSummary[]>;
  stop(runId: string): Promise<void>;
  checkAvailability(): Promise<RunnerAvailability>;
}
