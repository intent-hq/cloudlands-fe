import { describe, expect, it } from 'vitest';
import type { RemoteMachine } from '$shared/types/remote-machines';
import {
  initialAgentPlacement,
  resolveStartOnChoice,
  START_ON_BACKEND,
  START_ON_E2B,
  START_ON_HOST,
  startOnCloudId,
  type StartOnOption,
} from './start-on';

const machine = (id: string, extra: Partial<RemoteMachine> = {}): RemoteMachine => ({
  id,
  name: id,
  hosts: [],
  port: 7443,
  fingerprint: `fp-${id}`,
  state: 'connected',
  runningAgents: 0,
  addedAt: '2026-11-01T00:00:00Z',
  ...extra,
});

const row = (id: string, extra: Partial<StartOnOption> = {}): StartOnOption => ({
  id,
  label: id,
  platform: null,
  disabled: false,
  ...extra,
});

const MACHINES = [machine('d-mac'), machine('d-runner', { localRunner: true })];
const HOST_FIRST = [row(START_ON_HOST), row('d-mac')];
const TEAM = startOnCloudId('team');
const STAGING = startOnCloudId('staging');

describe('resolveStartOnChoice for the proposal card', () => {
  const cases: {
    name: string;
    chosen: string;
    rows: StartOnOption[];
    hidden?: boolean;
    shown: string;
    submitted: string;
  }[] = [
    {
      name: "a stamp on the backend's own local runner is the host, sent as picked",
      chosen: 'd-runner',
      rows: HOST_FIRST,
      shown: START_ON_HOST,
      submitted: START_ON_HOST,
    },
    {
      name: 'no stamp shows the host first in order but sends no placement',
      chosen: START_ON_BACKEND,
      rows: HOST_FIRST,
      shown: START_ON_HOST,
      submitted: START_ON_BACKEND,
    },
    {
      name: 'no stamp with a runner first in order shows and sends that runner',
      chosen: START_ON_BACKEND,
      rows: [row('d-mac'), row(START_ON_HOST)],
      shown: 'd-mac',
      submitted: 'd-mac',
    },
    {
      name: 'a host stamp on a host without its own row takes the first usable row',
      chosen: START_ON_HOST,
      rows: [row('d-off', { disabled: true }), row('d-mac')],
      shown: 'd-mac',
      submitted: 'd-mac',
    },
    {
      name: 'a removed machine stays shown so the card can say it is gone',
      chosen: 'd-gone',
      rows: HOST_FIRST,
      shown: 'd-gone',
      submitted: 'd-gone',
    },
    {
      name: 'an implicit E2B stamp names the only saved entry',
      chosen: START_ON_E2B,
      rows: [...HOST_FIRST, row(TEAM, { kind: 'cloud' })],
      shown: TEAM,
      submitted: TEAM,
    },
    {
      name: 'an implicit E2B stamp with several entries stays the legacy entry',
      chosen: START_ON_E2B,
      rows: [...HOST_FIRST, row(TEAM, { kind: 'cloud' }), row(STAGING, { kind: 'cloud' })],
      shown: START_ON_E2B,
      submitted: START_ON_E2B,
    },
    {
      name: 'a create that can only start on the backend ignores the stamp',
      chosen: 'd-mac',
      rows: HOST_FIRST,
      hidden: true,
      shown: START_ON_BACKEND,
      submitted: START_ON_BACKEND,
    },
  ];

  it.each(cases)('$name', ({ chosen, rows, hidden, shown, submitted }) => {
    expect(
      resolveStartOnChoice({ chosen, machines: MACHINES, rows, hidden, keepUnavailable: true }),
    ).toEqual({ shown, submitted });
  });
});

describe('resolveStartOnChoice for the New Workspace form', () => {
  it('replaces a removed machine with the first usable row', () => {
    expect(
      resolveStartOnChoice({ chosen: 'd-gone', machines: MACHINES, rows: HOST_FIRST }),
    ).toEqual({ shown: START_ON_HOST, submitted: START_ON_BACKEND });
  });

  it("sends a picked local runner as the host's own placement", () => {
    const { shown, submitted } = resolveStartOnChoice({
      chosen: 'd-runner',
      machines: MACHINES,
      rows: HOST_FIRST,
    });
    expect(shown).toBe(START_ON_HOST);
    expect(initialAgentPlacement(submitted)).toEqual({ target: 'local' });
  });
});
