import { describe, expect, it } from 'vitest';
import { buildDualAxisChartModel, findNearestPointIndex } from './storage-chart-model';

const GIB = 1024 * 1024 * 1024;

describe('buildDualAxisChartModel', () => {
  it('returns empty paths when no history samples exist', () => {
    const model = buildDualAxisChartModel([]);
    expect(model.points).toHaveLength(0);
    expect(model.spaceLinePath).toBe('');
    expect(model.rateLinePath).toBe('');
    expect(model.thresholdY).toBeNull();
  });

  it('computes dual-axis coordinates, threshold line, and nearest point lookup', () => {
    const samples = [
      {
        sampledAt: '2026-12-03T10:00:00Z',
        availableBytes: 40 * GIB,
        totalBytes: 100 * GIB,
        consumptionBytesPerSec: null,
      },
      {
        sampledAt: '2026-12-03T11:00:00Z',
        availableBytes: 35 * GIB,
        totalBytes: 100 * GIB,
        consumptionBytesPerSec: (5 * GIB) / 3600,
      },
      {
        sampledAt: '2026-12-03T12:00:00Z',
        availableBytes: 32 * GIB,
        totalBytes: 100 * GIB,
        consumptionBytesPerSec: (3 * GIB) / 3600,
      },
    ];

    const model = buildDualAxisChartModel(samples, { thresholdBytes: 10 * GIB });
    expect(model.points).toHaveLength(3);
    expect(model.spaceLinePath).toMatch(/^M/);
    expect(model.spaceAreaPath).toMatch(/^M/);
    expect(model.rateLinePath).toMatch(/^M/);
    expect(model.thresholdY).not.toBeNull();
    expect(model.zeroRateY).not.toBeNull();

    // Available space dropped from 40 GiB to 32 GiB -> SVG y increases downward.
    expect(model.points[2].spaceY).toBeGreaterThan(model.points[0].spaceY);

    // Rate at index 1 (5 GiB/h) is higher than rate at index 2 (3 GiB/h) -> smaller SVG y.
    expect(model.points[1].rateY!).toBeLessThan(model.points[2].rateY!);

    expect(findNearestPointIndex(model.points, model.points[0].x)).toBe(0);
    expect(findNearestPointIndex(model.points, model.points[2].x)).toBe(2);
  });
});
