import { createInterface } from 'node:readline';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import type { CodexBridgeEvent, CodexRunHandle, CodexRunInput, CodexRunner, CodexThreadListInput, CodexThreadSummary, RunnerAvailability } from './types.js';

export class ExecJsonRunner implements CodexRunner {
  private readonly active = new Map<string, ChildProcessWithoutNullStreams>();

  constructor(private readonly command: string, private readonly args: string[] = []) {}

  async start(input: CodexRunInput): Promise<CodexRunHandle> {
    return this.spawn(input);
  }

  async resume(threadId: string, input: CodexRunInput): Promise<CodexRunHandle> {
    return this.spawn({ ...input, threadId });
  }

  async stop(runId: string): Promise<void> {
    const child = this.active.get(runId);
    if (!child) return;
    child.kill('SIGTERM');
  }

  async listThreads(_input: CodexThreadListInput): Promise<CodexThreadSummary[]> {
    return [];
  }

  async checkAvailability(): Promise<RunnerAvailability> {
    return { ok: true, label: 'exec-json' };
  }

  private async spawn(input: CodexRunInput): Promise<CodexRunHandle> {
    const child = spawn(this.command, this.args, {
      cwd: input.cwdRealpath,
      env: { ...process.env, ...(input.env ?? {}), FEISHU_CODEX_PROMPT: input.prompt },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.active.set(input.runId, child);
    child.stdin.end(JSON.stringify(input), 'utf8');
    return {
      runId: input.runId,
      threadId: input.threadId,
      events: streamJsonEvents(child, () => this.active.delete(input.runId)),
      stop: async () => {
        child.kill('SIGTERM');
      },
    };
  }
}

async function* streamJsonEvents(child: ChildProcessWithoutNullStreams, done: () => void): AsyncGenerator<CodexBridgeEvent> {
  const rl = createInterface({ input: child.stdout, crlfDelay: Infinity });
  try {
    for await (const line of rl) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      const parsed = JSON.parse(trimmed) as CodexBridgeEvent;
      yield parsed;
    }
    const code = await waitExit(child);
    if (code !== 0) {
      yield { type: 'error', message: `exec-json exited with code ${code}` };
    }
  } catch (error) {
    yield { type: 'error', message: error instanceof Error ? error.message : String(error) };
  } finally {
    rl.close();
    done();
  }
}

function waitExit(child: ChildProcessWithoutNullStreams): Promise<number | null> {
  if (child.exitCode !== null) return Promise.resolve(child.exitCode);
  return new Promise((resolve) => child.once('exit', (code) => resolve(code)));
}
