import { createHash } from 'node:crypto';
import type { BridgeMessage, ChatType } from './types.js';

export function scopeForChat(input: {
  chatId?: string;
  threadId?: string;
  chatType?: ChatType;
  fileToken?: string;
  commentId?: string;
  nonce?: string;
  documentLevel?: boolean;
}): string {
  if (input.fileToken && input.documentLevel) return `doc:${hashId(input.fileToken)}`;
  if (input.fileToken && input.commentId) {
    return `comment:${hashId(input.fileToken)}:${hashId(input.commentId)}:${input.nonce ?? 'default'}`;
  }
  if (!input.chatId) throw new Error('chatId is required for chat scope');
  if (input.threadId) return `topic:${input.chatId}:${input.threadId}`;
  return `chat:${input.chatId}`;
}

export function messageRequiresMention(message: Pick<BridgeMessage, 'chatType' | 'mentions'>, botOpenId?: string): boolean {
  if (message.chatType === 'private') return false;
  return !hasRealBotMention(message.mentions, botOpenId);
}

export function hasRealBotMention(mentions: readonly { id: string; isBot?: boolean; isAll?: boolean }[], botOpenId?: string): boolean {
  return mentions.some((mention) => !mention.isAll && (mention.isBot || (botOpenId && mention.id === botOpenId)));
}

export function hashId(value: string): string {
  return createHash('sha256').update(value).digest('base64url').slice(0, 16);
}
