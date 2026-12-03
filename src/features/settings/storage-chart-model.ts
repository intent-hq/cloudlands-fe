/**
 * Pure dual-axis chart geometry for the Storage Settings disk-space chart.
 *
 * Left Y-axis: available disk space over time (bytes).
 * Right Y-axis: consumption rate (bytes/hour, positive = consuming disk,
 * negative = freeing disk).
 */

import { area, curveMonotoneX, line, scaleLinear, scaleTime } from 'd3';
import type { StorageDiskSample } from '$lib/client/app-client';

export interface ChartDimensions {
  width: number;
  height: number;
  marginTop: number;
  marginRight: number;
  marginBottom: number;
  marginLeft: number;
}

export const DEFAULT_CHART_DIMENSIONS: ChartDimensions = {
  width: 680,
  height: 220,
  marginTop: 14,
  marginRight: 72,
  marginBottom: 28,
  marginLeft: 66,
};

export interface ChartPoint {
  index: number;
  timestampMs: number;
  sampledAt: string;
  availableBytes: number;
  totalBytes: number;
  /** Consumption rate in bytes/hour (+ consuming, - freeing), or null. */
  rateBytesPerHour: number | null;
  x: number;
  spaceY: number;
  rateY: number | null;
}

export interface ChartTick {
  value: number;
  pos: number;
}

export interface DualAxisChartModel {
  dimensions: ChartDimensions;
  plotLeft: number;
  plotRight: number;
  plotTop: number;
  plotBottom: number;
  points: ChartPoint[];
  spaceLinePath: string;
  spaceAreaPath: string;
  rateLinePath: string;
  leftTicks: ChartTick[];
  rightTicks: ChartTick[];
  xTicks: ChartTick[];
  thresholdY: number | null;
  zeroRateY: number | null;
}

export function buildDualAxisChartModel(
  samples: readonly StorageDiskSample[],
  options: {
    thresholdBytes?: number | null;
    dimensions?: ChartDimensions;
  } = {},
): DualAxisChartModel {
  const dimensions = options.dimensions ?? DEFAULT_CHART_DIMENSIONS;
  const plotLeft = dimensions.marginLeft;
  const plotRight = dimensions.width - dimensions.marginRight;
  const plotTop = dimensions.marginTop;
  const plotBottom = dimensions.height - dimensions.marginBottom;

  const parsed = samples
    .map((s) => ({
      sample: s,
      timestampMs: Date.parse(s.sampledAt),
      rateBytesPerHour:
        s.consumptionBytesPerSec !== null && Number.isFinite(s.consumptionBytesPerSec)
          ? s.consumptionBytesPerSec * 3600
          : null,
    }))
    .filter((entry) => Number.isFinite(entry.timestampMs))
    .sort((a, b) => a.timestampMs - b.timestampMs);

  if (parsed.length === 0) {
    return {
      dimensions,
      plotLeft,
      plotRight,
      plotTop,
      plotBottom,
      points: [],
      spaceLinePath: '',
      spaceAreaPath: '',
      rateLinePath: '',
      leftTicks: [],
      rightTicks: [],
      xTicks: [],
      thresholdY: null,
      zeroRateY: null,
    };
  }

  const minTime = parsed[0].timestampMs;
  const maxTime =
    parsed[parsed.length - 1].timestampMs > minTime
      ? parsed[parsed.length - 1].timestampMs
      : minTime + 60_000;

  const xScale = scaleTime().domain([new Date(minTime), new Date(maxTime)]).range([plotLeft, plotRight]);

  const availValues = parsed.map((p) => p.sample.availableBytes);
  const thresholdBytes =
    typeof options.thresholdBytes === 'number' && options.thresholdBytes > 0
      ? options.thresholdBytes
      : null;

  let spaceMin = Math.min(...availValues);
  const spaceMax = Math.max(...availValues);
  if (thresholdBytes !== null) {
    spaceMin = Math.min(spaceMin, thresholdBytes);
  }
  const spaceSpan = Math.max(spaceMax - spaceMin, spaceMax * 0.05, 1024 * 1024 * 1024);
  const spaceDomainMin = Math.max(0, spaceMin - spaceSpan * 0.12);
  const spaceDomainMax = spaceMax + spaceSpan * 0.12;

  const spaceScale = scaleLinear()
    .domain([spaceDomainMin, spaceDomainMax])
    .nice(4)
    .range([plotBottom, plotTop]);

  const rateValues = parsed
    .map((p) => p.rateBytesPerHour)
    .filter((v): v is number => v !== null);
  const maxAbsRate = rateValues.reduce(
    (acc, v) => Math.max(acc, Math.abs(v)),
    256 * 1024 * 1024, // 256 MiB/h minimum visual span
  );
  const rateScale = scaleLinear()
    .domain([-maxAbsRate * 1.15, maxAbsRate * 1.15])
    .nice(4)
    .range([plotBottom, plotTop]);

  const points: ChartPoint[] = parsed.map((entry, index) => ({
    index,
    timestampMs: entry.timestampMs,
    sampledAt: entry.sample.sampledAt,
    availableBytes: entry.sample.availableBytes,
    totalBytes: entry.sample.totalBytes,
    rateBytesPerHour: entry.rateBytesPerHour,
    x: xScale(new Date(entry.timestampMs)),
    spaceY: spaceScale(entry.sample.availableBytes),
    rateY: entry.rateBytesPerHour !== null ? rateScale(entry.rateBytesPerHour) : null,
  }));

  const spaceLineGen = line<ChartPoint>()
    .x((d) => d.x)
    .y((d) => d.spaceY)
    .curve(curveMonotoneX);

  const spaceAreaGen = area<ChartPoint>()
    .x((d) => d.x)
    .y0(plotBottom)
    .y1((d) => d.spaceY)
    .curve(curveMonotoneX);

  const rateLineGen = line<ChartPoint>()
    .defined((d) => d.rateY !== null)
    .x((d) => d.x)
    .y((d) => d.rateY ?? plotBottom)
    .curve(curveMonotoneX);

  const thresholdY =
    thresholdBytes !== null &&
    thresholdBytes >= spaceScale.domain()[0] &&
    thresholdBytes <= spaceScale.domain()[1]
      ? spaceScale(thresholdBytes)
      : null;

  const zeroRateY = rateScale(0);

  return {
    dimensions,
    plotLeft,
    plotRight,
    plotTop,
    plotBottom,
    points,
    spaceLinePath: points.length >= 2 ? (spaceLineGen(points) ?? '') : '',
    spaceAreaPath: points.length >= 2 ? (spaceAreaGen(points) ?? '') : '',
    rateLinePath: points.filter((p) => p.rateY !== null).length >= 2 ? (rateLineGen(points) ?? '') : '',
    leftTicks: spaceScale.ticks(4).map((value) => ({ value, pos: spaceScale(value) })),
    rightTicks: rateScale.ticks(4).map((value) => ({ value, pos: rateScale(value) })),
    xTicks: xScale.ticks(5).map((d) => ({ value: d.getTime(), pos: xScale(d) })),
    thresholdY,
    zeroRateY,
  };
}

export function findNearestPointIndex(points: readonly ChartPoint[], svgX: number): number | null {
  if (points.length === 0) return null;
  let bestIdx = 0;
  let bestDist = Math.abs(points[0].x - svgX);
  for (let i = 1; i < points.length; i++) {
    const dist = Math.abs(points[i].x - svgX);
    if (dist < bestDist) {
      bestDist = dist;
      bestIdx = i;
    }
  }
  return bestIdx;
}
