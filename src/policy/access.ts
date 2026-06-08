import type { BridgeMessage } from '../gateway/types.js';
import type { ProfileConfig } from '../config/schema.js';
import { hasRealBotMention } from '../gateway/normalizer.js';

export type ActorRole = 'owner' | 'admin' | 'allowed-user' | 'group-member' | 'comment-mention' | 'denied';

export interface AccessDecision {
  ok: boolean;
  role: ActorRole;
  isAdmin: boolean;
  isOwner: boolean;
  reason?: 'unauthorized-user' | 'unauthorized-chat' | 'mention-required' | 'bot-actor';
}

export interface AccessContext {
  profile: ProfileConfig;
  message: Pick<BridgeMessage, 'source' | 'actorId' | 'actorType' | 'chatId' | 'chatType' | 'mentions'>;
  ownerOpenId?: string;
  botOpenId?: string;
}

export function evaluateAccess(context: AccessContext): AccessDecision {
  const { profile, message, ownerOpenId, botOpenId } = context;
  if (message.actorType === 'bot') return denied('bot-actor');
  const isOwner = Boolean(ownerOpenId && message.actorId === ownerOpenId);
  const isAdmin = isOwner || profile.access.admins.includes(message.actorId);
  if (isOwner) return allow('owner', true, true);
  if (isAdmin) return allow('admin', true, false);
  if (message.source === 'comment') {
    return hasRealBotMention(message.mentions, botOpenId) ? allow('comment-mention', false, false) : denied('mention-required');
  }

  if (message.chatType === 'private') {
    return profile.access.allowedUsers.includes(message.actorId)
      ? allow('allowed-user', false, false)
      : denied('unauthorized-user');
  }

  const chatAllowed = Boolean(message.chatId && profile.access.allowedChats.includes(message.chatId));
  if (!chatAllowed) return denied('unauthorized-chat');
  if (profile.access.requireMentionInGroup && !hasRealBotMention(message.mentions, botOpenId)) {
    return denied('mention-required');
  }
  return allow('group-member', false, false);
}

export function canRunAdminCommand(decision: AccessDecision): boolean {
  return decision.ok && decision.isAdmin;
}

function allow(role: ActorRole, isAdmin: boolean, isOwner: boolean): AccessDecision {
  return { ok: true, role, isAdmin, isOwner };
}

function denied(reason: NonNullable<AccessDecision['reason']>): AccessDecision {
  return { ok: false, role: 'denied', isAdmin: false, isOwner: false, reason };
}
