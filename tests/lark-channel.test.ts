import { beforeEach, describe, expect, it, vi } from 'vitest';
import { LarkChannelGateway } from '../src/gateway/lark-channel.js';

const connect = vi.fn(async () => undefined);
const disconnect = vi.fn(async () => undefined);
const on = vi.fn();
const rawRequest = vi.fn(async () => undefined);
const chatCreate = vi.fn(async () => ({ data: { chat_id: 'chat-new' } }));
const chatList = vi.fn(async () => ({ data: { items: [{ chat_id: 'chat-1', name: 'One' }] } }));
const fileCommentGet = vi.fn(async () => ({
  data: {
    reply_list: {
      replies: [
        {
          reply_id: 'reply-1',
          content: { elements: [{ type: 'text_run', text_run: { text: 'please help' } }] },
        },
      ],
    },
    quote: 'selected text',
    is_whole: false,
  },
}));
const fileCommentCreate = vi.fn(async () => undefined);
const createLarkChannel = vi.fn(() => ({
  connect,
  disconnect,
  on,
  send: vi.fn(),
  updateCard: vi.fn(),
  editMessage: vi.fn(),
  rawClient: {
      request: rawRequest,
      im: { v1: { chat: { create: chatCreate, list: chatList } } },
      drive: { v1: { fileComment: { get: fileCommentGet, create: fileCommentCreate } } },
  },
}));

vi.mock('@larksuiteoapi/node-sdk', () => ({
  createLarkChannel,
  Domain: { Feishu: 'feishu-domain', Lark: 'lark-domain' },
  LoggerLevel: { info: 'info' },
}));

describe('LarkChannelGateway', () => {
  beforeEach(() => {
    connect.mockClear();
    disconnect.mockReset();
    disconnect.mockResolvedValue(undefined);
    on.mockClear();
    rawRequest.mockClear();
    chatCreate.mockClear();
    chatList.mockClear();
    fileCommentGet.mockClear();
    fileCommentCreate.mockClear();
    createLarkChannel.mockClear();
  });

  it('connects the created long-connection channel', async () => {
    const gateway = new LarkChannelGateway({
      tenant: 'feishu',
      appId: 'cli_x',
      appSecret: 'secret',
    });

    await gateway.connect();

    expect(createLarkChannel).toHaveBeenCalledWith(
      expect.objectContaining({
        appId: 'cli_x',
        appSecret: 'secret',
        domain: 'feishu-domain',
        includeRawEvent: true,
        safety: { chatQueue: { enabled: false } },
        wsConfig: { pingTimeout: 3 },
        handshakeTimeoutMs: 8_000,
      }),
    );
    expect(on).toHaveBeenCalledWith(expect.objectContaining({ message: expect.any(Function) }));
    expect(connect).toHaveBeenCalledTimes(1);

    await gateway.disconnect();
    expect(disconnect).toHaveBeenCalledTimes(1);
  });

  it('normalizes incoming message resources', async () => {
    const gateway = new LarkChannelGateway({
      tenant: 'feishu',
      appId: 'cli_x',
      appSecret: 'secret',
    });
    const seen: unknown[] = [];
    gateway.onMessage((message) => {
      seen.push(message);
    });

    await gateway.connect();
    const handlers = on.mock.calls[0]?.[0] as { message?: (event: unknown) => Promise<void> };
    await handlers.message?.({
      chatId: 'c1',
      messageId: 'm1',
      senderId: 'u1',
      text: 'with image',
      resources: [{ type: 'image', fileKey: 'fk1', fileName: 'photo.png', mime: 'image/png', size: 123 }],
    });

    expect(JSON.stringify(seen[0])).toContain('fk1');
    expect(JSON.stringify(seen[0])).toContain('photo.png');
  });

  it('normalizes mentioned document comments and posts comment replies', async () => {
    const gateway = new LarkChannelGateway({
      tenant: 'feishu',
      appId: 'cli_x',
      appSecret: 'secret',
    });
    const seen: unknown[] = [];
    gateway.onMessage((message) => {
      seen.push(message);
    });

    await gateway.connect();
    const handlers = on.mock.calls[0]?.[0] as { comment?: (event: unknown) => Promise<void> };
    await handlers.comment?.({
      fileToken: 'doc-token',
      fileType: 'docx',
      commentId: 'comment-1',
      replyId: 'reply-1',
      mentionedBot: true,
      operator: { openId: 'u1' },
    });

    expect(JSON.stringify(seen[0])).toContain('comment');
    expect(JSON.stringify(seen[0])).toContain('please help');
    expect(JSON.stringify(seen[0])).toContain('selected text');

    await gateway.sendMessage(
      { commentTarget: { fileToken: 'doc-token', fileType: 'docx', commentId: 'comment-1' } },
      { mode: 'comment', content: 'plain reply' },
    );
    expect(rawRequest).toHaveBeenCalledWith(expect.objectContaining({ method: 'POST', data: expect.any(Object) }));
  });

  it('creates group chats through raw IM client', async () => {
    const gateway = new LarkChannelGateway({
      tenant: 'feishu',
      appId: 'cli_x',
      appSecret: 'secret',
    });

    await gateway.connect();
    const created = await gateway.createGroupChat({ name: 'Work item', inviteOpenId: 'ou_1' });

    expect(created).toEqual({ chatId: 'chat-new', name: 'Work item' });
    expect(chatCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ name: 'Work item', chat_mode: 'group', user_id_list: ['ou_1'] }),
        params: { user_id_type: 'open_id' },
      }),
    );
  });

  it('lists joined chats through raw IM client', async () => {
    const gateway = new LarkChannelGateway({
      tenant: 'feishu',
      appId: 'cli_x',
      appSecret: 'secret',
    });

    await gateway.connect();
    await expect(gateway.listJoinedChats()).resolves.toEqual([{ chatId: 'chat-1', name: 'One' }]);
    expect(chatList).toHaveBeenCalledWith(expect.objectContaining({ params: expect.objectContaining({ page_size: 100 }) }));
  });

  it('times out a stuck channel disconnect', async () => {
    vi.useFakeTimers();
    try {
      disconnect.mockImplementationOnce(() => new Promise(() => undefined));
      const gateway = new LarkChannelGateway({
        tenant: 'feishu',
        appId: 'cli_x',
        appSecret: 'secret',
        disconnectTimeoutMs: 10,
      });

      await gateway.connect();
      const assertion = expect(gateway.disconnect()).rejects.toThrow('Lark channel disconnect timed out');
      await vi.advanceTimersByTimeAsync(10);
      await assertion;
    } finally {
      vi.useRealTimers();
    }
  });
});
