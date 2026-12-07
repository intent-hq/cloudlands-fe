import { afterEach, describe, expect, it } from 'vitest';
import { applyLanguagePreference } from '$lib/i18n/locale';
import { formatLoadAverage, formatTransportLabel } from './daemon-status-format';

describe('formatLoadAverage', () => {
  afterEach(() => {
    applyLanguagePreference('en');
  });

  it('formats 1m / 5m / 15m load averages with two decimals', () => {
    expect(formatLoadAverage({ one: 1.42, five: 1.18, fifteen: 0.95 })).toBe('1.42, 1.18, 0.95');
    expect(formatLoadAverage({ one: 0, five: 2.5, fifteen: 1234.567 })).toBe('0.00, 2.50, 1234.57');
  });

  it('switches to a middot separator when the locale uses a comma decimal point', () => {
    applyLanguagePreference('de');
    expect(formatLoadAverage({ one: 1.42, five: 1.18, fifteen: 0.95 })).toBe('1,42 · 1,18 · 0,95');
  });
});

describe('formatTransportLabel', () => {
  it('labels the spawned sidecar without a target', () => {
    expect(formatTransportLabel({ mode: 'sidecar-uds', target: '/tmp/i.sock' })).toBe(
      'sidecar (UDS)',
    );
  });

  it('labels an external target verbatim when the connection is direct', () => {
    expect(formatTransportLabel({ mode: 'external-uds', target: '/tmp/i.sock' })).toBe(
      'external (/tmp/i.sock)',
    );
    expect(formatTransportLabel({ mode: 'external-ws', target: 'wss:h:443' })).toBe(
      'external (wss:h:443)',
    );
    expect(
      formatTransportLabel({ mode: 'external-ws', target: 'wss:h:443', connectedVia: 'direct' }),
    ).toBe('external (wss:h:443)');
  });

  it('appends "via tailcat" when the tunnel won the connection race', () => {
    expect(
      formatTransportLabel({ mode: 'external-ws', target: 'wss:h:443', connectedVia: 'tunnel' }),
    ).toBe('external (wss:h:443 via tailcat)');
  });

  it('falls back to a generic WebSocket label without a target', () => {
    expect(formatTransportLabel({ mode: 'external-ws' })).toBe('external (WebSocket)');
  });
});
