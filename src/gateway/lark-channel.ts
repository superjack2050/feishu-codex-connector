import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BridgeAction, BridgeCommentTarget, BridgeMessage, BridgeReply, BridgeResource, BridgeResourceData, ChannelGateway } from './types.js';
import type { Tenant } from '../config/schema.js';
import { scopeForChat } from './normalizer.js';

export interface LarkChannelGatewayOptions {
  tenant: Tenant;
  appId: string;
  appSecret: string;
  pollChats?: string[];
  pollIntervalMs?: number;
  disconnectTimeoutMs?: number;
}

export class LarkChannelGateway implements ChannelGateway {
  private channel: unknown;
  private messageHandler?: (message: BridgeMessage) => Promise<void> | void;
  private actionHandler?: (action: BridgeAction) => Promise<void> | void;
  private pollTimer?: ReturnType<typeof setInterval>;
  private readonly pollSeen = new Set<string>();
  private pollStartedAt = Math.floor(Date.now() / 1000);

  constructor(private readonly options: LarkChannelGatewayOptions) {}

  onMessage(handler: (message: BridgeMessage) => Promise<void> | void): void {
    this.messageHandler = handler;
  }

  onAction(handler: (action: BridgeAction) => Promise<void> | void): void {
    this.actionHandler = handler;
  }

  async connect(): Promise<void> {
    const sdk = await import('@larksuiteoapi/node-sdk');
    const createLarkChannel = (sdk as Record<string, unknown>).createLarkChannel as
      | ((options: Record<string, unknown>) => unknown)
      | undefined;
    if (!createLarkChannel) {
      throw new Error('@larksuiteoapi/node-sdk does not expose createLarkChannel');
    }
    this.channel = createLarkChannel({
      appId: this.options.appId,
      appSecret: this.options.appSecret,
      domain: this.options.tenant === 'lark' ? (sdk as Record<string, unknown>).Domain && (sdk as { Domain: Record<string, unknown> }).Domain.Lark : (sdk as { Domain: Record<string, unknown> }).Domain.Feishu,
      source: 'feishu-codex-connector',
      loggerLevel: (sdk as { LoggerLevel?: Record<string, unknown> }).LoggerLevel?.info,
      policy: {
        dmMode: 'open',
        requireMention: false,
        respondToMentionAll: false,
      },
      safety: {
        chatQueue: { enabled: false },
      },
      includeRawEvent: true,
      outbound: {
        streamThrottleMs: 400,
      },
      wsConfig: {
        pingTimeout: 3,
      },
      handshakeTimeoutMs: 8_000,
    });
    const channel = this.channel as { on?: (handlers: Record<string, unknown>) => void; connect?: () => Promise<void> };
    channel.on?.({
      message: async (event: unknown) => {
        console.log('[bridge:intake] message raw keys=' + Object.keys(record(event)).join(','));
        try {
          const normalized = normalizeMessage(event);
          console.log(
            `[bridge:intake] message normalized chat=${normalized.chatId ?? ''} scope=${normalized.scopeId} actor=${normalized.actorId} text=${normalized.text.slice(0, 40)}`,
          );
          await this.messageHandler?.(normalized);
        } catch (error) {
          console.error('[bridge:intake] message normalize/handler failed:', error instanceof Error ? error.stack ?? error.message : String(error));
        }
      },
      cardAction: async (event: unknown) => {
        console.log('[bridge:intake] cardAction raw keys=' + Object.keys(record(event)).join(','));
        try {
          await this.actionHandler?.(normalizeAction(event));
        } catch (error) {
          console.error('[bridge:intake] cardAction normalize/handler failed:', error instanceof Error ? error.stack ?? error.message : String(error));
        }
      },
      comment: async (event: unknown) => {
        console.log('[bridge:intake] comment raw keys=' + Object.keys(record(event)).join(','));
        try {
          const normalized = await this.normalizeComment(event);
          if (normalized) await this.messageHandler?.(normalized);
        } catch (error) {
          console.error('[bridge:intake] comment normalize/handler failed:', error instanceof Error ? error.stack ?? error.message : String(error));
        }
      },
      reject: (event: unknown) => {
        console.warn('[bridge:intake] reject ' + JSON.stringify(event));
      },
      reconnecting: () => {
        console.warn('[bridge:ws] reconnecting');
      },
      reconnected: () => {
        console.log('[bridge:ws] reconnected');
      },
      error: (error: unknown) => {
        console.error('[bridge:ws] error:', error instanceof Error ? error.stack ?? error.message : String(error));
      },
    });
    if (!channel.connect) {
      throw new Error('Lark channel does not expose connect');
    }
    await channel.connect();
    if (this.options.pollChats?.length) {
      this.startPollingFallback();
    }
  }

  async disconnect(): Promise<void> {
    if (this.pollTimer) clearInterval(this.pollTimer);
    this.pollTimer = undefined;
    const maybe = this.channel as { disconnect?: () => Promise<void>; close?: () => Promise<void> } | undefined;
    await withTimeout(
      maybe?.disconnect?.() ?? maybe?.close?.() ?? Promise.resolve(),
      this.options.disconnectTimeoutMs ?? 5_000,
      'Lark channel disconnect timed out',
    );
    this.channel = undefined;
  }

  async sendMessage(target: { chatId?: string; messageId?: string; commentScopeId?: string; commentTarget?: BridgeCommentTarget }, reply: BridgeReply): Promise<{ messageId?: string } | void> {
    const channel = this.channel as
      | {
          send?: (to: string, input: unknown, opts?: { replyTo?: string }) => Promise<{ messageId?: string } | void>;
        }
      | undefined;
    if (!channel) throw new Error('Lark channel is not connected');
    if (target.commentTarget) {
      await this.postCommentReply(target.commentTarget, String(reply.content));
      return;
    }
    if (target.chatId && channel.send) {
      return channel.send(target.chatId, toChannelInput(reply), target.messageId ? { replyTo: target.messageId } : undefined);
    }
    if (target.messageId && channel.send) {
      throw new Error('chatId is required when replying through Lark channel');
    }
    if (!channel.send) {
      throw new Error('Lark channel does not expose a supported send method');
    }
  }

  async updateMessage(messageId: string, reply: BridgeReply): Promise<void> {
    const channel = this.channel as { updateCard?: (messageId: string, card: object) => Promise<void>; editMessage?: (messageId: string, text: string) => Promise<void> } | undefined;
    if (reply.mode === 'card') {
      if (!channel?.updateCard) throw new Error('Lark channel does not expose updateCard');
      await channel.updateCard(messageId, reply.content as object);
      return;
    }
    if (!channel?.editMessage) throw new Error('Lark channel does not expose editMessage');
    await channel.editMessage(messageId, String(reply.content));
  }

  async downloadResource(message: BridgeMessage, resource: BridgeResource): Promise<BridgeResourceData> {
    const channel = this.channel as
      | {
          rawClient?: {
            im?: { v1?: { messageResource?: { get?: (input: unknown) => Promise<unknown> } } };
          };
        }
      | undefined;
    const get = channel?.rawClient?.im?.v1?.messageResource?.get;
    if (!get) throw new Error('Lark channel does not expose messageResource.get');
    const messageId = resource.messageId ?? message.messageId;
    if (!messageId) throw new Error('resource message_id is missing');
    if (!resource.fileKey) throw new Error('resource file_key is missing');
    const result = await get({
      params: { type: resource.kind },
      path: { message_id: messageId, file_key: resource.fileKey },
    });
    return {
      bytes: await resourceResultToBuffer(result),
      name: resource.name,
      mime: contentTypeFromResult(result) ?? resource.mime,
    };
  }

  async createGroupChat(input: { name: string; inviteOpenId: string; description?: string }): Promise<{ chatId: string; name: string }> {
    const create = (this.channel as
      | {
          rawClient?: {
            im?: { v1?: { chat?: { create?: (input: unknown) => Promise<unknown> } } };
          };
        }
      | undefined)?.rawClient?.im?.v1?.chat?.create;
    if (!create) throw new Error('Lark channel does not expose im.v1.chat.create');
    const result = await create({
      data: {
        name: input.name,
        description: input.description,
        chat_mode: 'group',
        chat_type: 'private',
        user_id_list: [input.inviteOpenId],
      },
      params: { user_id_type: 'open_id' },
    });
    const data = record(record(result).data);
    const chatId = stringValue(data.chat_id) ?? stringValue(data.chatId);
    if (!chatId) throw new Error('chat.create returned no chat_id');
    return { chatId, name: input.name };
  }

  async listJoinedChats(): Promise<Array<{ chatId: string; name?: string }>> {
    const list = (this.channel as
      | {
          rawClient?: {
            im?: { v1?: { chat?: { list?: (input: unknown) => Promise<unknown> } } };
          };
        }
      | undefined)?.rawClient?.im?.v1?.chat?.list;
    if (!list) throw new Error('Lark channel does not expose im.v1.chat.list');
    const out: Array<{ chatId: string; name?: string }> = [];
    let pageToken: string | undefined;
    do {
      const result = await list({ params: { page_size: 100, ...(pageToken ? { page_token: pageToken } : {}) } });
      const data = record(record(result).data);
      const items = Array.isArray(data.items) ? data.items : [];
      for (const item of items) {
        const row = record(item);
        const chatId = stringValue(row.chat_id) ?? stringValue(row.chatId);
        if (chatId) out.push({ chatId, name: stringValue(row.name) });
      }
      pageToken = stringValue(data.page_token) ?? stringValue(data.pageToken);
    } while (pageToken);
    return out;
  }

  private async normalizeComment(event: unknown): Promise<BridgeMessage | undefined> {
    const raw = record(event);
    const fileToken = stringValue(raw.fileToken) ?? stringValue(raw.file_token);
    const fileType = stringValue(raw.fileType) ?? stringValue(raw.file_type);
    const commentId = stringValue(raw.commentId) ?? stringValue(raw.comment_id);
    if (!fileToken || !fileType || !commentId || !isSupportedCommentFileType(fileType)) return undefined;
    const mentioned = Boolean(raw.mentionedBot ?? raw.mentioned_bot);
    if (!mentioned) return undefined;
    const replyId = stringValue(raw.replyId) ?? stringValue(raw.reply_id);
    const operator = record(raw.operator);
    const actorId = stringValue(operator.openId) ?? stringValue(operator.open_id) ?? stringValue(raw.operatorOpenId) ?? stringValue(raw.operator_open_id) ?? '';
    const context = await this.fetchCommentContext({ fileToken, fileType, commentId, replyId }).catch(() => ({
      question: stringValue(raw.text) ?? stringValue(raw.commentText) ?? stringValue(raw.comment_text) ?? '',
      quote: undefined,
      isWhole: false,
    }));
    const scopeId = scopeForChat({ fileToken, commentId });
    return {
      source: 'comment',
      scopeId,
      commentScopeId: scopeId,
      commentTarget: { fileToken, fileType, commentId, replyId, isWhole: context.isWhole },
      messageId: `comment:${commentId}:${replyId ?? 'root'}`,
      actorId,
      actorType: 'user',
      chatType: 'private',
      text: buildCommentPrompt({ fileToken, fileType, question: context.question, quote: context.quote, isWhole: context.isWhole }),
      mentions: [{ id: 'bot', isBot: true }],
      resources: [],
      raw: event,
    };
  }

  private async fetchCommentContext(input: {
    fileToken: string;
    fileType: string;
    commentId: string;
    replyId?: string;
  }): Promise<{ question: string; quote?: string; isWhole: boolean }> {
    const rawClient = (this.channel as { rawClient?: { drive?: { v1?: { fileComment?: { get?: (input: unknown) => Promise<unknown> } } } } } | undefined)?.rawClient;
    const get = rawClient?.drive?.v1?.fileComment?.get;
    if (!get) return { question: '', isWhole: false };
    const result = await get({
      params: { file_type: input.fileType },
      path: { file_token: input.fileToken, comment_id: input.commentId },
    });
    const data = record(record(result).data);
    const replies = Array.isArray(record(record(data.reply_list).replies).items)
      ? (record(record(data.reply_list).replies).items as unknown[])
      : Array.isArray(record(data.reply_list).replies)
        ? (record(data.reply_list).replies as unknown[])
        : [];
    return {
      question: extractCommentQuestion(replies, input.replyId),
      quote: stringValue(data.quote),
      isWhole: Boolean(data.is_whole),
    };
  }

  private async postCommentReply(target: BridgeCommentTarget, text: string): Promise<void> {
    const rawClient = (this.channel as
      | {
          rawClient?: {
            request?: (input: unknown) => Promise<unknown>;
            drive?: { v1?: { fileComment?: { create?: (input: unknown) => Promise<unknown> } } };
          };
        }
      | undefined)?.rawClient;
    if (!rawClient) throw new Error('Lark channel does not expose rawClient');
    if (!target.isWhole && rawClient.request) {
      const url = `/open-apis/drive/v1/files/${encodeURIComponent(target.fileToken)}/comments/${encodeURIComponent(target.commentId)}/replies?file_type=${encodeURIComponent(target.fileType)}`;
      try {
        await rawClient.request({ method: 'POST', url, data: commentContent(text) });
        return;
      } catch (error) {
        if (responseCode(error) !== 1069302) throw error;
      }
    }
    const create = rawClient.drive?.v1?.fileComment?.create;
    if (!create) throw new Error('Lark channel does not expose fileComment.create');
    await create({
      params: { file_type: target.fileType },
      path: { file_token: target.fileToken },
      data: {
        reply_list: {
          replies: [{ content: commentContent(text).content }],
        },
      },
    });
  }

  private startPollingFallback(): void {
    const tick = (): void => {
      void this.pollOnce().catch((error) => {
        console.error('[bridge:poll] failed:', error instanceof Error ? error.stack ?? error.message : String(error));
      });
    };
    console.log('[bridge:poll] enabled chats=' + this.options.pollChats?.join(','));
    tick();
    this.pollTimer = setInterval(tick, this.options.pollIntervalMs ?? 3000);
  }

  private async pollOnce(): Promise<void> {
    const token = await this.tenantAccessToken();
    const end = Math.floor(Date.now() / 1000) + 60;
    for (const chatId of this.options.pollChats ?? []) {
      const url = new URL('https://open.feishu.cn/open-apis/im/v1/messages');
      url.searchParams.set('container_id_type', 'chat');
      url.searchParams.set('container_id', chatId);
      url.searchParams.set('start_time', String(this.pollStartedAt));
      url.searchParams.set('end_time', String(end));
      url.searchParams.set('page_size', '50');
      const resp = await fetch(url, { headers: { authorization: `Bearer ${token}` } });
      const json = (await resp.json()) as { code?: number; msg?: string; data?: { items?: unknown[] } };
      if (json.code !== 0) {
        console.warn(`[bridge:poll] message list failed chat=${chatId} code=${json.code} msg=${json.msg ?? ''}`);
        continue;
      }
      const items = [...(json.data?.items ?? [])].sort((a, b) => Number(record(a).create_time ?? 0) - Number(record(b).create_time ?? 0));
      for (const item of items) {
        const raw = record(item);
        const messageId = stringValue(raw.message_id);
        if (!messageId || this.pollSeen.has(messageId)) continue;
        this.pollSeen.add(messageId);
        const sender = record(raw.sender);
        if (sender.sender_type === 'app' || sender.id === this.options.appId) continue;
        const normalized = normalizeMessageListItem(raw, chatId);
        console.log(`[bridge:poll] message chat=${chatId} actor=${normalized.actorId} text=${normalized.text.slice(0, 40)}`);
        await this.messageHandler?.(normalized);
      }
    }
  }

  private async tenantAccessToken(): Promise<string> {
    const resp = await fetch('https://open.feishu.cn/open-apis/auth/v3/tenant_access_token/internal', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ app_id: this.options.appId, app_secret: this.options.appSecret }),
    });
    const json = (await resp.json()) as { code?: number; tenant_access_token?: string; msg?: string };
    if (!json.tenant_access_token) throw new Error(`tenant token failed code=${json.code} msg=${json.msg ?? ''}`);
    return json.tenant_access_token;
  }
}

function toChannelInput(reply: BridgeReply): unknown {
  if (reply.mode === 'card') return { card: reply.content };
  if (reply.mode === 'markdown') return { markdown: String(reply.content) };
  return { text: String(reply.content) };
}

function normalizeMessage(event: unknown): BridgeMessage {
  const raw = record(event);
  const chatId = stringValue(raw.chatId) ?? stringValue(raw.chat_id);
  const threadId = stringValue(raw.threadId) ?? stringValue(raw.thread_id) ?? stringValue(raw.rootId) ?? stringValue(raw.root_id);
  const chatType = raw.chatType === 'group' || raw.chat_type === 'group' ? 'group' : threadId ? 'topic' : raw.chatType === 'topic' ? 'topic' : 'private';
  const messageId = stringValue(raw.messageId) ?? stringValue(raw.message_id) ?? '';
  return {
    source: 'im',
    scopeId: scopeForChat({ chatId, threadId, chatType }),
    chatId,
    threadId,
    messageId,
    actorId: stringValue(raw.senderId) ?? stringValue(raw.sender_id) ?? stringValue(record(raw.sender).openId) ?? stringValue(record(raw.sender).open_id) ?? '',
    actorName: stringValue(raw.senderName) ?? stringValue(record(raw.sender).name),
    actorType: raw.senderType === 'bot' || raw.sender_type === 'bot' ? 'bot' : 'user',
    chatType,
    text: stringValue(raw.text) ?? stringValue(raw.content) ?? '',
    mentions: Array.isArray(raw.mentions)
      ? raw.mentions.map((mention) => {
          const item = record(mention);
          return {
            id: stringValue(item.id) ?? stringValue(item.openId) ?? stringValue(item.open_id) ?? '',
            name: stringValue(item.name),
            isBot: Boolean(item.isBot ?? item.is_bot),
            isAll: Boolean(item.isAll ?? item.is_all),
          };
        })
      : [],
    resources: normalizeResources(raw, messageId),
    raw: event,
  };
}

function normalizeAction(event: unknown): BridgeAction {
  const raw = record(event);
  const value = record(raw.value ?? record(raw.action).value);
  const chatId = stringValue(value.chatId) ?? stringValue(value.chat_id) ?? stringValue(raw.chatId) ?? stringValue(raw.chat_id) ?? '';
  return {
    source: 'card',
    token: stringValue(value.token) ?? stringValue(raw.token) ?? '',
    value,
    scopeId: stringValue(value.scopeId) ?? stringValue(value.scope_id) ?? stringValue(raw.scopeId) ?? stringValue(raw.scope_id) ?? (chatId ? scopeForChat({ chatId }) : ''),
    chatId,
    messageId: stringValue(raw.messageId) ?? stringValue(raw.message_id) ?? '',
    operatorOpenId: stringValue(raw.operatorOpenId) ?? stringValue(raw.operator_open_id) ?? stringValue(record(raw.operator).openId) ?? '',
    raw: event,
    formValues: record(raw.formValues ?? raw.form_values),
  };
}

function normalizeMessageListItem(raw: Record<string, unknown>, chatId: string): BridgeMessage {
  const sender = record(raw.sender);
  const body = record(raw.body);
  const content = parseContent(stringValue(body.content) ?? '');
  const messageId = stringValue(raw.message_id) ?? '';
  return {
    source: 'im',
    scopeId: scopeForChat({ chatId }),
    chatId,
    messageId,
    actorId: stringValue(sender.id) ?? '',
    actorType: sender.sender_type === 'app' ? 'bot' : 'user',
    chatType: 'private',
    text: stringValue(content.text) ?? stringValue(body.content) ?? '',
    mentions: [],
    resources: normalizeResources({ ...raw, content, resources: raw.resources }, messageId),
    raw,
  };
}

function normalizeResources(raw: Record<string, unknown>, messageId: string): BridgeResource[] {
  const source = Array.isArray(raw.resources)
    ? raw.resources
    : Array.isArray(record(raw.message).resources)
      ? (record(raw.message).resources as unknown[])
      : [];
  const out = source.map((entry) => normalizeResource(record(entry), messageId)).filter((entry): entry is BridgeResource => Boolean(entry));
  if (out.length) return out;
  const content = record(raw.content);
  const messageType = stringValue(raw.messageType) ?? stringValue(raw.message_type) ?? stringValue(raw.type);
  const kind = normalizeResourceKind(messageType);
  const fileKey =
    stringValue(content.file_key) ??
    stringValue(content.fileKey) ??
    stringValue(content.image_key) ??
    stringValue(content.imageKey) ??
    stringValue(content.file_id);
  if (!kind || !fileKey) return [];
  return [
    {
      kind,
      fileKey,
      messageId,
      name: stringValue(content.file_name) ?? stringValue(content.fileName),
      mime: stringValue(content.mime) ?? stringValue(content.mime_type),
      size: numberValue(content.size),
      required: true,
    },
  ];
}

function normalizeResource(value: Record<string, unknown>, messageId: string): BridgeResource | undefined {
  const kind = normalizeResourceKind(stringValue(value.type) ?? stringValue(value.kind));
  if (!kind) return undefined;
  const fileKey =
    stringValue(value.fileKey) ??
    stringValue(value.file_key) ??
    stringValue(value.imageKey) ??
    stringValue(value.image_key);
  if (!fileKey) return undefined;
  return {
    kind,
    fileKey,
    messageId,
    name: stringValue(value.fileName) ?? stringValue(value.file_name) ?? stringValue(value.name),
    mime: stringValue(value.mime) ?? stringValue(value.mime_type),
    size: numberValue(value.size),
    required: true,
  };
}

function normalizeResourceKind(value: string | undefined): BridgeResource['kind'] | undefined {
  if (value === 'image' || value === 'file' || value === 'audio' || value === 'video' || value === 'sticker') return value;
  return undefined;
}

function isSupportedCommentFileType(value: string): boolean {
  return value === 'doc' || value === 'docx' || value === 'sheet' || value === 'file';
}

function buildCommentPrompt(input: { fileToken: string; fileType: string; question: string; quote?: string; isWhole: boolean }): string {
  return [
    'I was mentioned in a Feishu/Lark cloud document comment.',
    `Document: https://feishu.cn/${input.fileType}/${input.fileToken}`,
    `File token: ${input.fileToken}`,
    `File type: ${input.fileType}`,
    `Comment scope: ${input.isWhole ? 'whole document' : 'inline comment'}`,
    input.quote ? `Quoted text:\n${input.quote}` : undefined,
    '',
    `User question:\n${input.question}`,
    '',
    'The bridge owns the comment reply API. Do not call document comment APIs. Return plain text only; avoid markdown, code fences, tool logs, and internal reasoning.',
  ]
    .filter((line) => line !== undefined)
    .join('\n');
}

function extractCommentQuestion(replies: unknown[], replyId?: string): string {
  const records = replies.map((reply) => record(reply));
  const target = (replyId ? records.find((reply) => stringValue(reply.reply_id) === replyId) : undefined) ?? records.at(-1);
  if (!target) return '';
  const elements = record(record(target.content).elements);
  const array = Array.isArray(record(target.content).elements) ? (record(target.content).elements as unknown[]) : Array.isArray(elements.items) ? (elements.items as unknown[]) : [];
  return array
    .map((entry) => {
      const item = record(entry);
      if (item.type === 'text_run') return stringValue(record(item.text_run).text) ?? '';
      if (item.type === 'docs_link') return stringValue(record(item.docs_link).url) ?? '';
      return '';
    })
    .join('')
    .trim();
}

function commentContent(text: string): { content: { elements: Array<{ type: 'text_run'; text_run: { text: string } }> } } {
  return { content: { elements: [{ type: 'text_run', text_run: { text } }] } };
}

function responseCode(error: unknown): number | undefined {
  return numberValue(record(record(record(error).response).data).code);
}

function parseContent(value: string): Record<string, unknown> {
  try {
    return JSON.parse(value) as Record<string, unknown>;
  } catch {
    return {};
  }
}

async function resourceResultToBuffer(result: unknown): Promise<Buffer> {
  if (Buffer.isBuffer(result)) return result;
  if (result instanceof ArrayBuffer) return Buffer.from(result);
  if (ArrayBuffer.isView(result)) return Buffer.from(result.buffer, result.byteOffset, result.byteLength);
  const raw = record(result);
  if (typeof raw.writeFile === 'function') {
    const dir = await mkdtemp(join(tmpdir(), 'feishu-codex-resource-'));
    const path = join(dir, 'resource');
    try {
      await (raw.writeFile as (path: string) => Promise<void>)(path);
      return await readFile(path);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
  const data = raw.data;
  if (Buffer.isBuffer(data)) return data;
  if (data instanceof ArrayBuffer) return Buffer.from(data);
  if (ArrayBuffer.isView(data)) return Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  if (typeof data === 'string') return Buffer.from(data);
  const body = raw.body;
  if (body && typeof body === 'object' && Symbol.asyncIterator in body) {
    const chunks: Buffer[] = [];
    for await (const chunk of body as AsyncIterable<Buffer | Uint8Array | string>) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    return Buffer.concat(chunks);
  }
  throw new Error('unsupported resource download result');
}

function contentTypeFromResult(result: unknown): string | undefined {
  const headers = record(record(result).headers);
  const value = stringValue(headers['content-type']) ?? stringValue(headers['Content-Type']);
  return value?.split(';')[0]?.trim().toLowerCase();
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
}

function stringValue(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function numberValue(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), timeoutMs);
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}
