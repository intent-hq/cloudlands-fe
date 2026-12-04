import { describe, expect, it } from 'vitest';
import { browserConnectErrorPort, parseProviderErrorText, plainFailureLine } from '../failure-text';

describe('plainFailureLine', () => {
  it('strips transport wrappers and trailing payloads to the first sentence', () => {
    expect(
      plainFailureLine(
        'internal error: session/prompt failed: JSON-RPC error -32603: Internal error: Failed to refresh OAuth token: another process is refreshing it. This is usually transient: {"errorKind":"server_error"}',
      ),
    ).toBe('Failed to refresh OAuth token: another process is refreshing it.');
  });

  it('reads a bare status code as plain text', () => {
    expect(plainFailureLine('⚠ NOT_FOUND (code 404): Requested entity was not found.')).toBe(
      "The model or resource wasn't found.",
    );
  });
});

describe('parseProviderErrorText', () => {
  it('moves request diagnostics behind details and keeps the policy sentence readable', () => {
    const parsed = parseProviderErrorText(
      'API Error: The safeguards flagged this message (https://example.com/aup).\n\nTry rephrasing the request.\n\nDetails: `[reasoning_extraction]`\n\nRequest ID: req_011ChdPXJjhQjq4Kcdu2vXmU\n\nMessage ID: msg_011ChdPXK43Z3oNNhyBNAZ8rThis request was blocked by the terms.',
    );
    expect(parsed).toEqual({
      summary:
        'The safeguards flagged this message ([https://example.com/aup](https://example.com/aup)).\n\nTry rephrasing the request.\n\nThis request was blocked by the terms.',
      details:
        'Details: [reasoning_extraction]\n\nRequest ID: req_011ChdPXJjhQjq4Kcdu2vXmU\n\nMessage ID: msg_011ChdPXK43Z3oNNhyBNAZ8r',
    });
  });

  it('maps a status-code reply and leaves ordinary prose alone', () => {
    expect(
      parseProviderErrorText('\n⚠ NOT_FOUND (code 404): Requested entity was not found.\n'),
    ).toEqual({
      summary: "The model or resource wasn't found.",
      details: '⚠ NOT_FOUND (code 404): Requested entity was not found.',
    });
    expect(parseProviderErrorText('API Error: rate limited, retrying')).toBeNull();
    expect(parseProviderErrorText('The build passed (code 200 everywhere).')).toBeNull();
  });
});

describe('browserConnectErrorPort', () => {
  it('recognizes the app tab error with and without a port', () => {
    expect(
      browserConnectErrorPort('Cannot connect to localhost:54952. The server may not be running.'),
    ).toBe('54952');
    expect(
      browserConnectErrorPort('Cannot connect to localhost. The server may not be running.'),
    ).toBe('');
    expect(browserConnectErrorPort('Why cannot connect to localhost:3000?')).toBeNull();
  });
});
