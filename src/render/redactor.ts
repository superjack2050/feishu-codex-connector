const KEY_PATTERNS = [
  /sk-[A-Za-z0-9_-]{20,}/g,
  /OPENAI_API_KEY=([^\s]+)/g,
  /app_secret["']?\s*[:=]\s*["']?([A-Za-z0-9_-]{12,})/gi,
];

export function redactSecrets(text: string, explicitSecrets: readonly string[] = []): string {
  let next = text;
  for (const secret of explicitSecrets.filter(Boolean)) {
    next = next.split(secret).join('<redacted>');
  }
  for (const pattern of KEY_PATTERNS) {
    next = next.replace(pattern, (match, group: unknown) => (typeof group === 'string' ? match.replace(group, '<redacted>') : '<redacted>'));
  }
  return next;
}
