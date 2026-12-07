/**
 * One-shot stash for a user-submitted OAuth code or callback URL so secrets
 * never travel through Redux action payloads or the action ring buffer.
 */
let pendingCode: string | null = null;

export function stashAuthFlowCode(code: string): void {
  pendingCode = code.trim();
}

export function takeAuthFlowCode(): string | null {
  const value = pendingCode;
  pendingCode = null;
  return value;
}
