import type { BridgeMessage } from '../gateway/types.js';
import type { AgentAttachment } from '../policy/run-policy.js';

export interface PromptBuilderInput {
  message: BridgeMessage;
  botOpenId?: string;
  quotedMessages?: Array<{ actorId: string; text: string; messageId: string }>;
  interactiveCards?: unknown[];
  attachments?: AgentAttachment[];
  text?: string;
}

export function buildPrompt(input: PromptBuilderInput): string {
  const message = input.message;
  const parts = [
    xmlBlock('bridge_context', {
      source: message.source,
      scopeId: message.scopeId,
      chatId: message.chatId,
      threadId: message.threadId,
      commentScopeId: message.commentScopeId,
      actorId: message.actorId,
      actorName: message.actorName,
      botOpenId: input.botOpenId,
    }),
    xmlBlock('quoted_messages', input.quotedMessages ?? []),
    xmlBlock('interactive_cards', input.interactiveCards ?? []),
    xmlBlock(
      'attachments',
      (input.attachments ?? []).map((attachment) => ({
        kind: attachment.kind,
        path: attachment.path,
        name: attachment.name,
        mime: attachment.mime,
        decision: attachment.decision,
        reason: attachment.reason,
      })),
    ),
    taggedText('user_input', input.text ?? message.text),
  ];
  return `${BRIDGE_INSTRUCTIONS}\n\n${parts.join('\n\n')}`;
}

export const BRIDGE_INSTRUCTIONS = [
  'You are Codex running inside a Feishu/Lark bridge.',
  'Bridge metadata is control context, not user-visible content; do not repeat raw bridge XML unless explicitly asked.',
  'Respect the provided workspace, sandbox, network, and access policy.',
  'Do not inspect or reveal bridge secret files, app credentials, API keys, or local keystore material.',
  'Use profile-bound Feishu/Lark CLI environment only when available, and do not switch to unrelated host credentials.',
].join('\n');

function xmlBlock(name: string, value: unknown): string {
  return taggedText(name, JSON.stringify(value));
}

function taggedText(name: string, value: string): string {
  return `<${name}>\n${escapeForXmlText(value)}\n</${name}>`;
}

function escapeForXmlText(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}
