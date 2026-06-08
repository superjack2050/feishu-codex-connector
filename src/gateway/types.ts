export type BridgeSource = 'im' | 'card' | 'comment';
export type ActorType = 'user' | 'bot';
export type ChatType = 'private' | 'group' | 'topic';

export interface BridgeMention {
  id: string;
  name?: string;
  isBot?: boolean;
  isAll?: boolean;
}

export interface BridgeResource {
  kind: 'image' | 'file' | 'audio' | 'video' | 'sticker';
  fileKey?: string;
  messageId?: string;
  name?: string;
  mime?: string;
  size?: number;
  required?: boolean;
}

export interface BridgeResourceData {
  bytes: Buffer;
  name?: string;
  mime?: string;
}

export interface BridgeCommentTarget {
  fileToken: string;
  fileType: string;
  commentId: string;
  replyId?: string;
  isWhole?: boolean;
}

export interface BridgeMessage {
  source: BridgeSource;
  scopeId: string;
  chatId?: string;
  threadId?: string;
  commentScopeId?: string;
  commentTarget?: BridgeCommentTarget;
  messageId: string;
  actorId: string;
  actorName?: string;
  actorType?: ActorType;
  chatType: ChatType;
  text: string;
  mentions: BridgeMention[];
  resources: BridgeResource[];
  raw: unknown;
}

export interface BridgeAction {
  source: 'card';
  token: string;
  value?: Record<string, unknown>;
  scopeId: string;
  chatId: string;
  messageId: string;
  operatorOpenId: string;
  raw: unknown;
  formValues?: Record<string, unknown>;
}

export interface BridgeReply {
  mode: 'card' | 'markdown' | 'text' | 'comment';
  content: unknown;
}

export interface ChannelGateway {
  onMessage?(handler: (message: BridgeMessage) => Promise<void> | void): void;
  onAction?(handler: (action: BridgeAction) => Promise<void> | void): void;
  connect(): Promise<void>;
  disconnect(): Promise<void>;
  sendMessage(target: { chatId?: string; messageId?: string; commentScopeId?: string; commentTarget?: BridgeCommentTarget }, reply: BridgeReply): Promise<{ messageId?: string } | void>;
  updateMessage?(messageId: string, reply: BridgeReply): Promise<void>;
  downloadResource?(message: BridgeMessage, resource: BridgeResource): Promise<BridgeResourceData>;
  createGroupChat?(input: { name: string; inviteOpenId: string; description?: string }): Promise<{ chatId: string; name: string }>;
  listJoinedChats?(): Promise<Array<{ chatId: string; name?: string }>>;
}
