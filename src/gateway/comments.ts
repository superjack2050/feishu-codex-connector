import type { ChannelGateway } from './types.js';
import type { CodexRunner } from '../runner/types.js';
import type { ProfileConfig } from '../config/schema.js';

export interface CommentRunInput {
  profile: ProfileConfig;
  runner: CodexRunner;
  gateway: ChannelGateway;
  commentScopeId: string;
  prompt: string;
  cwdRealpath: string;
  apiKey?: string;
}

export async function runDocumentComment(input: CommentRunInput): Promise<string> {
  const handle = await input.runner.start({
    runId: `comment_${Date.now()}`,
    prompt: input.prompt,
    cwdRealpath: input.cwdRealpath,
    sandbox: input.profile.permissions.defaultAccess === 'read-only' ? 'read-only' : 'workspace-write',
    networkAccess: input.profile.permissions.networkAccess,
    apiKey: input.apiKey,
    codexHome: input.profile.codex.codexHome,
  });
  let text = '';
  for await (const event of handle.events) {
    if (event.type === 'text') text += event.delta;
    if (event.type === 'error') text += `\n${event.message}`;
  }
  const plain = stripMarkdown(text.trim());
  await input.gateway.sendMessage({ commentScopeId: input.commentScopeId }, { mode: 'comment', content: plain });
  return plain;
}

export function stripMarkdown(value: string): string {
  return value
    .replace(/\*\*(.*?)\*\*/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .trim();
}
