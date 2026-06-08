import { Codex, type Input, type ThreadOptions } from '@openai/codex-sdk';
import { access } from 'node:fs/promises';
import { join } from 'node:path';
import { SdkEventTranslator } from './sdk-translator.js';
import type { CodexBridgeEvent, CodexRunHandle, CodexRunInput, CodexRunner, CodexThreadListInput, CodexThreadSummary, RunnerAvailability } from './types.js';

export class CodexSdkRunner implements CodexRunner {
  private readonly active = new Map<string, CodexRunHandle>();

  async start(input: CodexRunInput): Promise<CodexRunHandle> {
    return this.run(input);
  }

  async resume(threadId: string, input: CodexRunInput): Promise<CodexRunHandle> {
    return this.run({ ...input, threadId });
  }

  async stop(runId: string): Promise<void> {
    await this.active.get(runId)?.stop();
  }

  async listThreads(_input: CodexThreadListInput): Promise<CodexThreadSummary[]> {
    return [];
  }

  async checkAvailability(): Promise<RunnerAvailability> {
    try {
      const pkg = await import('@openai/codex-sdk');
      return { ok: Boolean(pkg.Codex), label: 'Codex SDK' };
    } catch (error) {
      return { ok: false, label: 'Codex SDK', detail: error instanceof Error ? error.message : String(error) };
    }
  }

  private async run(input: CodexRunInput): Promise<CodexRunHandle> {
    const abort = new AbortController();
    let stopReason: 'interrupted' | 'timeout' | undefined;
    const timeout =
      input.idleTimeoutMs && input.idleTimeoutMs > 0
        ? setTimeout(() => {
            stopReason = 'timeout';
            abort.abort();
          }, input.idleTimeoutMs)
        : undefined;
    const env = minimalCodexEnv(input);
    const codex = new Codex({
      ...(input.codexPath ? { codexPathOverride: input.codexPath } : {}),
      ...(input.apiKey ? { apiKey: input.apiKey } : {}),
      ...(input.baseUrl ? { baseUrl: input.baseUrl } : {}),
      env,
      config: {
        ...(input.config ?? {}),
        sandbox_workspace_write: { network_access: input.networkAccess },
      },
    });
    const options: ThreadOptions = {
      workingDirectory: input.cwdRealpath,
      skipGitRepoCheck: true,
      sandboxMode: input.sandbox,
      networkAccessEnabled: input.networkAccess,
      approvalPolicy: 'never',
    };
    const thread = input.threadId ? codex.resumeThread(input.threadId, options) : codex.startThread(options);
    const events = this.streamEvents(
      input,
      thread.runStreamed(toSdkInput(input), { signal: abort.signal }).then((turn) => turn.events),
      () => stopReason,
      () => {
        if (timeout) clearTimeout(timeout);
      },
    );
    const handle: CodexRunHandle = {
      runId: input.runId,
      threadId: input.threadId,
      events,
      stop: async () => {
        stopReason = 'interrupted';
        abort.abort();
      },
    };
    this.active.set(input.runId, handle);
    return handle;
  }

  private async *streamEvents(
    input: CodexRunInput,
    sourcePromise: Promise<AsyncGenerator<unknown>>,
    getStopReason: () => 'interrupted' | 'timeout' | undefined,
    cleanup: () => void,
  ): AsyncGenerator<CodexBridgeEvent> {
    const translator = new SdkEventTranslator();
    let terminal = false;
    try {
      const source = await sourcePromise;
      for await (const raw of source) {
        for (const event of translator.translate(raw as Parameters<SdkEventTranslator['translate']>[0])) {
          if (event.type === 'done' || event.type === 'error') terminal = true;
          yield event;
        }
      }
      const reason = getStopReason();
      if (!terminal && reason) yield { type: 'done', reason };
    } catch (error) {
      const reason = getStopReason();
      if (reason) yield { type: 'done', reason };
      else yield { type: 'error', message: error instanceof Error ? error.message : String(error) };
    } finally {
      cleanup();
      this.active.delete(input.runId);
    }
  }
}

function toSdkInput(input: CodexRunInput): Input {
  if (!input.imagePaths?.length) return input.prompt;
  return [
    { type: 'text', text: input.prompt },
    ...input.imagePaths.map((path) => ({ type: 'local_image' as const, path })),
  ];
}

function minimalCodexEnv(input: CodexRunInput): Record<string, string> {
  const keep = ['PATH', 'HOME', 'SHELL', 'TMPDIR', 'TEMP', 'TMP', 'LANG', 'LC_ALL', 'LC_CTYPE'];
  const env: Record<string, string> = {};
  for (const key of keep) {
    const value = process.env[key];
    if (value) env[key] = value;
  }
  if (input.codexHome) env.CODEX_HOME = input.codexHome;
  return { ...env, ...(input.env ?? {}) };
}

export async function codexBinaryLooksAvailable(codexPath: string): Promise<boolean> {
  const path = codexPath.includes('/') ? codexPath : join(process.cwd(), codexPath);
  return access(path).then(() => true, () => false);
}
