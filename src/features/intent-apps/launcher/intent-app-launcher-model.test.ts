import { describe, expect, it } from 'vitest';
import type { IntentApp } from '$shared/intent-apps/intent-apps-types';
import { privilegedAppFixture } from '../intent-apps-fixtures';
import { launcherApps, moveLauncherSelection } from './intent-app-launcher-model';

function app(id: string, name: string, approved = true): IntentApp {
  const base = privilegedAppFixture();
  return {
    ...base,
    id,
    name,
    approval: approved
      ? { ...base.approval, status: 'approved', bundleHash: base.bundleHash }
      : { status: 'pending', level: null, features: [], bundleHash: null, approvedAt: null },
  };
}

describe('launcherApps', () => {
  const apps = [
    app('standup-notes', 'Standup Notes'),
    app('pomodoro', 'Pomodoro Timer'),
    app('reading-list', 'Reading List', false),
    app('timesheet', 'timesheet'),
  ];

  it('lists only openable apps, by name', () => {
    expect(launcherApps(apps, '').map((a) => a.id)).toEqual([
      'pomodoro',
      'standup-notes',
      'timesheet',
    ]);
  });

  it('puts name prefix matches before other matches', () => {
    expect(launcherApps(apps, ' TIME ').map((a) => a.id)).toEqual(['timesheet', 'pomodoro']);
  });

  it('matches the id', () => {
    expect(launcherApps(apps, 'standup-').map((a) => a.id)).toEqual(['standup-notes']);
  });

  it('returns nothing when no app matches', () => {
    expect(launcherApps(apps, 'reading')).toEqual([]);
  });
});

describe('moveLauncherSelection', () => {
  it('moves across a row and stops at the ends', () => {
    expect(moveLauncherSelection(0, 6, 'ArrowLeft')).toBe(0);
    expect(moveLauncherSelection(0, 6, 'ArrowRight')).toBe(1);
    expect(moveLauncherSelection(5, 6, 'ArrowRight')).toBe(5);
  });

  it('moves by a row when that tile exists', () => {
    expect(moveLauncherSelection(1, 6, 'ArrowDown')).toBe(5);
    expect(moveLauncherSelection(2, 6, 'ArrowDown')).toBe(2);
    expect(moveLauncherSelection(5, 6, 'ArrowUp')).toBe(1);
    expect(moveLauncherSelection(1, 6, 'ArrowUp')).toBe(1);
  });

  it('jumps to the first and last tile, and clamps a stale index', () => {
    expect(moveLauncherSelection(3, 6, 'Home')).toBe(0);
    expect(moveLauncherSelection(0, 6, 'End')).toBe(5);
    expect(moveLauncherSelection(9, 3, 'ArrowLeft')).toBe(1);
    expect(moveLauncherSelection(0, 0, 'ArrowRight')).toBe(0);
  });
});
