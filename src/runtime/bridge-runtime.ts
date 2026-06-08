import { CallbackAuth } from '../render/callback-auth.js';
import { MemoryCallbackNonceStore } from '../render/callback-store.js';
import { buildRunCard, renderMarkdownFallback, type RunCardContext } from '../render/card.js';
import { applyRunEvent, createRunState, type RunState } from '../render/run-state.js';
import type { ProfileConfig } from '../config/schema.js';
import { SecretResolver } from '../config/secret-resolver.js';
import type { ChannelGateway, BridgeMessage, BridgeAction } from '../gateway/types.js';
import { stripMarkdown } from '../gateway/comments.js';
import { MediaCache } from '../media/cache.js';
import { resolveMessageAttachments } from '../media/resolve.js';
import { buildPrompt } from '../prompt/builder.js';
import { evaluateAccess } from '../policy/access.js';
import type { CodexBridgeEvent, CodexRunner } from '../runner/types.js';
import { SessionCatalog } from '../session/catalog.js';
import { ResumeNonceStore } from '../session/resume-nonce.js';
import { SessionStore } from '../session/store.js';
import { WorkspaceStore } from '../workspace/store.js';
import { RunOrchestrator } from './orchestrator.js';
import { PendingMessageQueue, type PendingQueueItem } from './pending-queue.js';
import { parseCommand, routeCommand } from '../commands/router.js';
import type { ProfilePaths } from '../config/paths.js';
import type { AccessDecision } from '../policy/access.js';

const CARD_RENDER_THROTTLE_MS = 400;

export interface BindBridgeRuntimeInput {
  profile: ProfileConfig;
  paths: ProfilePaths;
  gateway: ChannelGateway;
  runner: CodexRunner;
  secretResolver: SecretResolver;
  appSecret: string;
  ownerOpenId?: string;
  botOpenId?: string;
  bootstrapOwner?: boolean;
  saveProfile?: (profile: ProfileConfig) => Promise<void>;
  processSnapshot?: () => Promise<unknown> | unknown;
  lifecycle?: {
    exit?: (target?: string) => Promise<void>;
    reconnect?: () => Promise<void>;
  };
}

type RuntimeRunEntry = {
  state: RunState;
  context: RunCardContext;
  messageId?: string;
  initialSendPending?: boolean;
  renderPending?: boolean;
  renderTimer?: ReturnType<typeof setTimeout>;
  lastRenderAt?: number;
  commentTarget?: BridgeMessage['commentTarget'];
  commentScopeId?: string;
};

export function bindBridgeRuntime(input: BindBridgeRuntimeInput): RunOrchestrator {
  const sessions = new SessionStore(input.paths.sessions);
  const sessionCatalog = new SessionCatalog(input.paths.sessionCatalog);
  const workspaces = new WorkspaceStore(input.paths.workspaces);
  const mediaCache = new MediaCache(input.paths.mediaDir);
  void mediaCache.gc(input.profile.attachments.cacheTtlMs).catch(() => undefined);
  const callbackAuth = new CallbackAuth([{ version: 1, secret: input.appSecret }], new MemoryCallbackNonceStore());
  const resumeNonces = new ResumeNonceStore();
  const states = new Map<string, RuntimeRunEntry>();

  let orchestrator!: RunOrchestrator;
  const pending = new PendingMessageQueue<BridgeMessage, { access: AccessDecision }>({
    debounceMs: input.profile.preferences.debounceMs,
    flush: async (_scopeId, items) => {
      await submitPendingMessages(input, orchestrator, pending, states, callbackAuth, mediaCache, items);
    },
  });

  orchestrator = new RunOrchestrator({
    profile: input.profile,
    runner: input.runner,
    secretResolver: input.secretResolver,
    sessions,
    sessionCatalog,
    workspaces,
    onEvent: async (scopeId, event) => {
      await renderEvent(input.gateway, states, scopeId, event);
      if (event.type === 'done' || event.type === 'error') {
        pending.unblock(scopeId);
      }
    },
  });

  input.gateway.onMessage?.(async (message) => {
    await maybeBootstrapOwner(input, message);
    const access = evaluateAccess({ profile: input.profile, message, ownerOpenId: input.ownerOpenId, botOpenId: input.botOpenId });
    console.log(`[bridge:access] scope=${message.scopeId} actor=${message.actorId} ok=${access.ok} role=${access.role} reason=${access.reason ?? ''}`);
    if (!access.ok) return;
    const parsed = parseCommand(message.text);
    const command = await routeCommand({
      profile: input.profile,
      access,
      message,
      sessions,
      sessionCatalog,
      workspaces,
      runner: input.runner,
      stopScope: (scopeId) => orchestrator.stop(scopeId),
      queueSnapshot: (scopeId) => ({ run: orchestrator.snapshot(scopeId), pending: pending.snapshot(scopeId) }),
      processSnapshot: input.processSnapshot,
      saveProfile: input.saveProfile,
      callbackAuth,
      resumeNonces,
      gateway: input.gateway,
      lifecycle: input.lifecycle,
    });
    if (command.handled) {
      if (parsed && cancelsPending(parsed.name, parsed.args)) pending.cancel(message.scopeId);
      if (command.reply) await sendBridgeReply(input.gateway, message, command.reply);
      return;
    }
    if (orchestrator.isActive(message.scopeId)) pending.block(message.scopeId);
    pending.push(message.scopeId, { message, payload: { access } });
  });

  input.gateway.onAction?.(async (action) => {
    const actionCommand = typeof action.value?.command === 'string' ? action.value.command : undefined;
    if (actionCommand) {
      const token = typeof action.value?.token === 'string' ? action.value.token : '';
      const verified = callbackAuth.verify(token, {
        runId: 'command',
        scopeId: typeof action.value?.scopeId === 'string' ? action.value.scopeId : action.scopeId,
        chatId: typeof action.value?.chatId === 'string' ? action.value.chatId : action.chatId,
        operatorOpenId: action.operatorOpenId,
        action: actionCommand,
        policyFingerprint: 'command',
      });
      if (!verified.ok) {
        await input.gateway.sendMessage({ chatId: action.chatId, messageId: action.messageId }, { mode: 'text', content: `Action denied: ${verified.reason}` });
        return;
      }
      const message = messageFromAction(action, actionCommand, input.botOpenId);
      const access = evaluateAccess({ profile: input.profile, message, ownerOpenId: input.ownerOpenId, botOpenId: input.botOpenId });
      if (!access.ok) {
        await input.gateway.sendMessage({ chatId: action.chatId, messageId: action.messageId }, { mode: 'text', content: `Action denied: ${access.reason ?? 'unauthorized'}` });
        return;
      }
      const parsed = parseCommand(message.text);
      const command = await routeCommand({
        profile: input.profile,
        access,
        message,
        sessions,
        sessionCatalog,
        workspaces,
        runner: input.runner,
        stopScope: (scopeId) => orchestrator.stop(scopeId),
        queueSnapshot: (scopeId) => ({ run: orchestrator.snapshot(scopeId), pending: pending.snapshot(scopeId) }),
        processSnapshot: input.processSnapshot,
        saveProfile: input.saveProfile,
        callbackAuth,
        formValues: action.formValues,
        resumeNonces,
        gateway: input.gateway,
        lifecycle: input.lifecycle,
      });
      if (command.handled) {
        if (parsed && cancelsPending(parsed.name, parsed.args)) pending.cancel(message.scopeId);
        if (command.reply) await input.gateway.sendMessage({ chatId: message.chatId, messageId: message.messageId }, command.reply);
      }
      return;
    }

    const entry = states.get(action.scopeId);
    if (!entry || action.token.length === 0) return;
    const verified = callbackAuth.verify(action.token, {
      runId: entry.state.runId,
      scopeId: action.scopeId,
      chatId: action.chatId,
      operatorOpenId: action.operatorOpenId,
      action: 'stop',
      policyFingerprint: entry.context.policyFingerprint,
    });
    if (!verified.ok) return;
    await orchestrator.stop(action.scopeId);
  });

  return orchestrator;
}

async function maybeBootstrapOwner(input: BindBridgeRuntimeInput, message: BridgeMessage): Promise<void> {
  if (!input.bootstrapOwner) return;
  if (message.chatType !== 'private' || message.actorType === 'bot' || !message.actorId) return;
  const access = input.profile.access;
  const hasConfiguredOperator =
    Boolean(input.ownerOpenId) ||
    access.admins.length > 0 ||
    access.allowedUsers.length > 0 ||
    access.allowedChats.length > 0;
  if (hasConfiguredOperator) return;
  access.admins.push(message.actorId);
  access.allowedUsers.push(message.actorId);
  await input.saveProfile?.(input.profile);
  console.log(`bootstrapped owner/admin open_id=${message.actorId}`);
}

async function submitPendingMessages(
  input: BindBridgeRuntimeInput,
  orchestrator: RunOrchestrator,
  pending: PendingMessageQueue<BridgeMessage, { access: AccessDecision }>,
  states: Map<
    string,
    RuntimeRunEntry
  >,
  callbackAuth: CallbackAuth,
  mediaCache: MediaCache,
  items: PendingQueueItem<BridgeMessage, { access: AccessDecision }>[],
): Promise<void> {
  const first = items[0];
  if (!first) return;
  const message = first.message;
  const attachmentsByMessage = await Promise.all(
    items.map((item) => resolveMessageAttachments({ gateway: input.gateway, cache: mediaCache, message: item.message })),
  );
  const prompt = items
    .map((item, index) => buildPrompt({ message: item.message, botOpenId: input.botOpenId, attachments: attachmentsByMessage[index] ?? [] }))
    .join('\n\n');
  const attachments = attachmentsByMessage.flat();
  pending.block(message.scopeId);
  const result = await orchestrator.submit({ message, access: first.payload.access, prompt, attachments });
  if ('queued' in result) {
    return;
  }
  if (!result.ok) {
    pending.unblock(message.scopeId);
    await sendBridgeReply(input.gateway, message, { mode: 'text', content: result.userVisible });
    return;
  }
  const state = { ...createRunState(result.handle.runId), status: 'running' as const };
  const context: RunCardContext = {
    scopeId: message.scopeId,
    chatId: message.chatId ?? '',
    operatorOpenId: message.actorId,
    policyFingerprint: result.policy.policyFingerprint,
    workspaceLabel: result.cwdRealpath,
    sandbox: result.policy.sandbox,
    authMode: input.profile.codex.auth.mode,
    callbackAuth,
  };
  if (message.commentTarget) {
    states.set(message.scopeId, { state, context, commentTarget: message.commentTarget, commentScopeId: message.commentScopeId });
    return;
  }
  states.set(message.scopeId, { state, context, initialSendPending: true });
  const sent = await input.gateway.sendMessage({ chatId: message.chatId, messageId: message.messageId }, { mode: 'card', content: buildRunCard(state, context) });
  const entry = states.get(message.scopeId);
  if (entry) {
    entry.initialSendPending = false;
    if (sent?.messageId) entry.messageId = sent.messageId;
    if (entry.renderPending) await flushRender(input.gateway, entry);
  }
}

function cancelsPending(name: string, args: readonly string[]): boolean {
  if (name === '/new' || name === '/reset' || name === '/cd' || name === '/stop') return true;
  return name === '/ws' && args[0] === 'use';
}

function messageFromAction(action: BridgeAction, command: string, botOpenId?: string): BridgeMessage {
  const chatType = normalizeActionChatType(action.value?.chatType);
  return {
    source: 'card',
    scopeId: typeof action.value?.scopeId === 'string' ? action.value.scopeId : action.scopeId,
    chatId: typeof action.value?.chatId === 'string' ? action.value.chatId : action.chatId,
    messageId: action.messageId,
    actorId: action.operatorOpenId,
    actorType: 'user',
    chatType,
    text: command,
    mentions: botOpenId && chatType !== 'private' ? [{ id: botOpenId, isBot: true }] : [],
    resources: [],
    raw: action.raw,
  };
}

function normalizeActionChatType(value: unknown): BridgeMessage['chatType'] {
  return value === 'private' || value === 'group' || value === 'topic' ? value : 'private';
}

async function sendBridgeReply(gateway: ChannelGateway, message: BridgeMessage, reply: { mode: 'card' | 'markdown' | 'text' | 'comment'; content: unknown }): Promise<void> {
  if (message.commentTarget) {
    await gateway.sendMessage(
      { commentScopeId: message.commentScopeId, commentTarget: message.commentTarget },
      { mode: 'comment', content: plainCommentText(reply.content) },
    );
    return;
  }
  await gateway.sendMessage({ chatId: message.chatId, messageId: message.messageId }, reply);
}

function plainCommentText(content: unknown): string {
  if (typeof content === 'string') return stripMarkdown(content);
  return 'This command is not available in document comments.';
}

async function renderEvent(
  gateway: ChannelGateway,
  states: Map<string, RuntimeRunEntry>,
  scopeId: string,
  event: CodexBridgeEvent,
): Promise<void> {
  const entry = states.get(scopeId);
  if (!entry) return;
  entry.state = applyRunEvent(entry.state, event);
  if (entry.commentTarget) {
    if (isTerminalEvent(event)) {
      const text = entry.state.text.trim() || entry.state.error || titleForComment(entry.state.status);
      await gateway.sendMessage(
        { commentScopeId: entry.commentScopeId, commentTarget: entry.commentTarget },
        { mode: 'comment', content: plainCommentText(text) },
      );
    }
    return;
  }
  entry.renderPending = true;
  if (entry.initialSendPending) return;
  if (isTerminalEvent(event)) {
    if (entry.renderTimer) clearTimeout(entry.renderTimer);
    entry.renderTimer = undefined;
    await flushRender(gateway, entry);
    return;
  }
  const now = Date.now();
  const last = entry.lastRenderAt ?? 0;
  if (now - last < CARD_RENDER_THROTTLE_MS) {
    if (!entry.renderTimer) {
      entry.renderTimer = setTimeout(() => {
        entry.renderTimer = undefined;
        void flushRender(gateway, entry);
      }, CARD_RENDER_THROTTLE_MS - (now - last));
    }
    return;
  }
  await flushRender(gateway, entry);
}

async function flushRender(
  gateway: ChannelGateway,
  entry: RuntimeRunEntry,
): Promise<void> {
  if (!entry.renderPending) return;
  entry.renderPending = false;
  entry.lastRenderAt = Date.now();
  const reply =
    entry.context.callbackAuth && entry.context.chatId
      ? { mode: 'card' as const, content: buildRunCard(entry.state, entry.context) }
      : { mode: 'markdown' as const, content: renderMarkdownFallback(entry.state) };
  if (entry.messageId && gateway.updateMessage) {
    await gateway.updateMessage(entry.messageId, reply).catch(() => undefined);
  } else {
    const sent = await gateway.sendMessage({ chatId: entry.context.chatId }, reply).catch(() => undefined);
    if (sent?.messageId) entry.messageId = sent.messageId;
  }
}

function isTerminalEvent(event: CodexBridgeEvent): boolean {
  return event.type === 'done' || event.type === 'error';
}

function titleForComment(status: RunState['status']): string {
  if (status === 'interrupted') return 'Stopped.';
  if (status === 'timeout') return 'Timed out.';
  if (status === 'error') return 'Codex failed.';
  return 'Done.';
}
