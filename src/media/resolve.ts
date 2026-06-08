import type { ChannelGateway, BridgeMessage, BridgeResource } from '../gateway/types.js';
import type { AgentAttachment } from '../policy/run-policy.js';
import { MediaCache } from './cache.js';

export async function resolveMessageAttachments(input: {
  gateway: ChannelGateway;
  cache: MediaCache;
  message: BridgeMessage;
}): Promise<AgentAttachment[]> {
  const out: AgentAttachment[] = [];
  for (const resource of input.message.resources) {
    const kind = attachmentKind(resource);
    const required = resource.required !== false;
    if (!kind) {
      if (required) out.push({ kind: 'file', required, decision: 'rejected', reason: `unsupported attachment kind: ${resource.kind}` });
      continue;
    }
    if (!input.gateway.downloadResource) {
      out.push({ kind, required, decision: 'rejected', reason: 'resource download unavailable' });
      continue;
    }
    try {
      const data = await input.gateway.downloadResource(input.message, resource);
      const cached = await input.cache.putBytes(data.bytes, { name: data.name ?? resource.name, mime: data.mime ?? resource.mime });
      out.push({
        kind,
        path: cached.path,
        name: data.name ?? resource.name,
        bytes: cached.bytes,
        mime: data.mime ?? resource.mime ?? cached.mime,
        required,
      });
    } catch (error) {
      out.push({
        kind,
        required,
        decision: 'rejected',
        reason: error instanceof Error ? error.message : 'resource download failed',
      });
    }
  }
  return out;
}

function attachmentKind(resource: BridgeResource): AgentAttachment['kind'] | undefined {
  if (resource.kind === 'image') return 'image';
  if (resource.kind === 'file') return 'file';
  return undefined;
}
