import { readFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import type { SecretRef } from './schema.js';
import type { LocalKeystore } from './keystore.js';
import { expandTilde } from './paths.js';

export interface SecretResolverOptions {
  keystore?: LocalKeystore;
  env?: NodeJS.ProcessEnv;
}

export class SecretResolver {
  private readonly env: NodeJS.ProcessEnv;

  constructor(private readonly options: SecretResolverOptions = {}) {
    this.env = options.env ?? process.env;
  }

  async resolve(ref: SecretRef): Promise<string> {
    if (ref.source === 'keystore') {
      const value = await this.options.keystore?.get(ref.id);
      if (!value) throw new Error(`secret not found: ${ref.id}`);
      return value;
    }
    if (ref.source === 'env') {
      const value = this.env[ref.name];
      if (!value) throw new Error(`environment secret not set: ${ref.name}`);
      return value;
    }
    if (ref.source === 'file') {
      return (await readFile(expandTilde(ref.path), 'utf8')).trim();
    }
    return runSecretCommand(ref.command, ref.args ?? []);
  }
}

function runSecretCommand(command: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    child.stdout.on('data', (chunk: Buffer) => stdout.push(chunk));
    child.stderr.on('data', (chunk: Buffer) => stderr.push(chunk));
    child.on('error', reject);
    child.on('exit', (code) => {
      if (code === 0) {
        resolve(Buffer.concat(stdout).toString('utf8').trim());
      } else {
        reject(new Error(`secret exec failed with code ${code}: ${Buffer.concat(stderr).toString('utf8').trim()}`));
      }
    });
  });
}
