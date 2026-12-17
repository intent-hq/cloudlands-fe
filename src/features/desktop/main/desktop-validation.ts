import { z } from 'zod';
import { ReverseRpcHandlerError } from '../../backend/main/json-rpc-client';
import type { DesktopError, DesktopTargetMismatchReason } from '../../../shared/types/desktop';

const id = z.string().min(1).max(512);
const finite = z.number().finite();
const point = z.object({ x: finite.nonnegative(), y: finite.nonnegative() }).strict();
const region = z
  .object({
    x: finite.nonnegative(),
    y: finite.nonnegative(),
    width: finite.positive(),
    height: finite.positive(),
  })
  .strict();
const windowId = id.optional();
const coordScaling = {
  imageWidth: finite.positive().optional(),
  imageHeight: finite.positive().optional(),
  cropOffset: point.optional(),
  cropWidth: finite.positive().optional(),
  cropHeight: finite.positive().optional(),
};
const withPairedImageDims = <
  T extends z.ZodType<{
    imageWidth?: number;
    imageHeight?: number;
    cropOffset?: { x: number; y: number };
    cropWidth?: number;
    cropHeight?: number;
  }>,
>(
  schema: T,
) =>
  schema.refine(
    (v) =>
      (v.imageWidth === undefined) === (v.imageHeight === undefined) &&
      (v.cropWidth === undefined) === (v.cropHeight === undefined) &&
      (v.cropWidth === undefined || v.cropOffset !== undefined) &&
      (v.cropOffset === undefined || v.imageWidth === undefined || v.cropWidth !== undefined),
    'Invalid coordinate scaling or crop dimension pairing',
  );
const position = {
  displayId: id.optional(),
  layoutId: id,
  ...point.shape,
  windowId,
  ...coordScaling,
};
const batchPosition = {
  displayId: id.optional(),
  layoutId: id.optional(),
  ...point.shape,
  windowId,
  ...coordScaling,
};
const screenshotOptions = {
  displayId: id.optional(),
  layoutId: id.optional(),
  maxEdge: z.number().int().min(0).max(8192).optional(),
  format: z.enum(['jpeg', 'png']).optional(),
  quality: z.number().int().min(1).max(100).optional(),
  inline: z.boolean().optional(),
  saveAsset: z.boolean().optional(),
  cropWindowId: id.optional(),
  region: region.optional(),
  diffFrom: id.optional(),
  diffMode: z.enum(['auto', 'crop', 'skip']).optional(),
  maxAgeMs: z.number().int().min(0).max(10000).optional(),
};
const namedKeys = new Set([
  'Enter',
  'Tab',
  'Escape',
  'Backspace',
  'Delete',
  'Insert',
  'Home',
  'End',
  'PageUp',
  'PageDown',
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'Space',
  ...Array.from({ length: 24 }, (_, i) => `F${i + 1}`),
]);
const unicodeText = z
  .string()
  .refine(
    (t) =>
      Buffer.byteLength(t, 'utf8') <= 16384 &&
      !/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(t),
  );
const keypressFields = {
  windowId,
  key: z
    .string()
    .refine((k) => namedKeys.has(k) || ([...k].length === 1 && !/[\p{C}\p{Z}]/u.test(k))),
  modifiers: z
    .array(z.enum(['Shift', 'Control', 'Alt', 'Meta']))
    .max(4)
    .refine((m) => new Set(m).size === m.length)
    .optional(),
};
const clickElementSchema = z
  .object({ kind: z.literal('clickElement'), elementId: id, windowId })
  .strict();
const setValueSchema = z
  .object({ kind: z.literal('setValue'), elementId: id, value: unicodeText, windowId })
  .strict();
const pressMenuSchema = z
  .object({
    kind: z.literal('pressMenu'),
    path: z.array(z.string().min(1).max(256)).min(1).max(8),
    windowId,
  })
  .strict();
const batchStepSchema = z.union([
  z.object({ kind: z.literal('screenshot'), ...screenshotOptions }).strict(),
  withPairedImageDims(z.object({ kind: z.literal('move'), ...batchPosition }).strict()),
  withPairedImageDims(
    z
      .object({
        kind: z.literal('click'),
        ...batchPosition,
        button: z.enum(['left', 'right']).optional(),
        clickCount: z.union([z.literal(1), z.literal(2)]).optional(),
      })
      .strict(),
  ),
  z.object({ kind: z.literal('type'), windowId, text: unicodeText }).strict(),
  z.object({ kind: z.literal('keypress'), ...keypressFields }).strict(),
  withPairedImageDims(
    z
      .object({ kind: z.literal('scroll'), ...batchPosition, deltaX: finite, deltaY: finite })
      .strict(),
  ),
  withPairedImageDims(
    z
      .object({
        kind: z.literal('drag'),
        displayId: id.optional(),
        layoutId: id.optional(),
        from: point,
        to: point,
        windowId,
        ...coordScaling,
      })
      .strict(),
  ),
  z.object({ kind: z.literal('focusWindow'), windowId: id }).strict(),
  z.object({ kind: z.literal('wait'), ms: z.number().int().min(10).max(5000) }).strict(),
  z
    .object({
      kind: z.literal('waitForChange'),
      timeoutMs: z.number().int().min(50).max(5000).optional(),
      settleMs: z.number().int().min(0).max(2000).optional(),
      displayId: id.optional(),
      layoutId: id.optional(),
      windowId,
    })
    .strict(),
  clickElementSchema,
  setValueSchema,
  pressMenuSchema,
]);
const desktopActionSchema = z.union([
  z.object({ kind: z.literal('listDisplay') }).strict(),
  z.object({ kind: z.literal('screenshot'), ...screenshotOptions }).strict(),
  withPairedImageDims(z.object({ kind: z.literal('move'), ...position }).strict()),
  withPairedImageDims(
    z
      .object({
        kind: z.literal('click'),
        ...position,
        button: z.enum(['left', 'right']).optional(),
        clickCount: z.union([z.literal(1), z.literal(2)]).optional(),
      })
      .strict(),
  ),
  z.object({ kind: z.literal('type'), windowId, text: unicodeText }).strict(),
  z.object({ kind: z.literal('keypress'), ...keypressFields }).strict(),
  withPairedImageDims(
    z.object({ kind: z.literal('scroll'), ...position, deltaX: finite, deltaY: finite }).strict(),
  ),
  withPairedImageDims(
    z
      .object({
        kind: z.literal('drag'),
        displayId: id.optional(),
        layoutId: id,
        from: point,
        to: point,
        windowId,
        ...coordScaling,
      })
      .strict(),
  ),
  z.object({ kind: z.literal('focusWindow'), windowId: id }).strict(),
  z
    .object({
      kind: z.literal('batch'),
      steps: z.array(batchStepSchema).min(1).max(32),
      layoutId: id.optional(),
      displayId: id.optional(),
      windowId,
      captureAfter: z.boolean().optional(),
      settleMs: z.number().int().min(0).max(2000).optional(),
      captureOptions: z.object(screenshotOptions).strict().optional(),
    })
    .strict()
    .refine(
      (b) =>
        b.steps.every(
          (step) => !('x' in step || 'from' in step) || Boolean(step.layoutId ?? b.layoutId),
        ),
      'Coordinate batch steps require layoutId on the step or batch',
    ),
  z
    .object({
      kind: z.literal('uiTree'),
      windowId,
      maxDepth: z.number().int().min(1).max(20).optional(),
      maxNodes: z.number().int().min(1).max(500).optional(),
      interactiveOnly: z.boolean().optional(),
      query: z.string().max(256).optional(),
    })
    .strict(),
  clickElementSchema,
  setValueSchema,
  pressMenuSchema,
]);
const binding = { workspaceId: id, agentId: id, principalId: id, connectionEpoch: id };
const session = { ...binding, computerId: id, sessionId: id };
const command = {
  ...session,
  commandId: id,
  sequence: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
};
const desktopRequestSchema = z.discriminatedUnion('operation', [
  z.object({ operation: z.literal('prepare'), ...binding }).strict(),
  z
    .object({
      operation: z.literal('startControl'),
      ...session,
      agentName: id,
      leaseMs: z.literal(15000),
      stopReportToken: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
      frameStream: z.boolean().optional(),
    })
    .strict(),
  z.object({ operation: z.literal('renew'), ...session, leaseMs: z.literal(15000) }).strict(),
  z.object({ operation: z.literal('endControl'), ...session }).strict(),
  z
    .object({ operation: z.literal('prepareCommand'), ...command, action: desktopActionSchema })
    .strict(),
  z.object({ operation: z.literal('execute'), ...command, deadlineId: id }).strict(),
  z
    .object({
      operation: z.literal('executeCommand'),
      ...command,
      ttlMs: z.number().int().min(1000).max(30000),
      action: desktopActionSchema,
    })
    .strict(),
]);
export type DesktopRequest = z.infer<typeof desktopRequestSchema>;
export function desktopFailure(
  code: string,
  detail: string,
  execution?: DesktopError['execution'],
  reason?: DesktopTargetMismatchReason,
): ReverseRpcHandlerError {
  const numeric =
    code === 'forbidden'
      ? -32003
      : [
            'invalid-params',
            'desktop-not-active',
            'desktop-stale-request',
            'desktop-stale-command',
            'desktop-stale-layout',
            'desktop-display-selection-required',
            'desktop-display-unavailable',
            'desktop-command-expired',
            'desktop-target-mismatch',
          ].includes(code)
        ? -32602
        : -32603;
  return new ReverseRpcHandlerError(numeric, detail, {
    code,
    detail,
    ...(execution ? { execution } : {}),
    ...(reason ? { reason } : {}),
  });
}
/** Exact model guidance required by the window-targeting contract. */
const TARGET_MISMATCH_DETAIL =
  'The target window is not ready for input. Call ws.desktop.focusWindow({ windowId }) if needed, take a new screenshot to confirm the target, then retry.';
export function targetMismatch(
  reason: DesktopTargetMismatchReason,
  execution: 'not_started' | 'partial',
): ReverseRpcHandlerError {
  return desktopFailure('desktop-target-mismatch', TARGET_MISMATCH_DETAIL, execution, reason);
}
export function parseDesktopRequest(raw: unknown): DesktopRequest {
  const result = desktopRequestSchema.safeParse(raw);
  if (!result.success)
    throw desktopFailure('invalid-params', 'Invalid desktop control request', 'not_started');
  return result.data;
}
