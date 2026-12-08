// @ui-invariant
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { cleanup, render, screen } from '@testing-library/svelte';
import { afterEach, describe, expect, it } from 'vitest';
import {
  PORTAL_LAYER_Z_INDEX,
  resolvePortalLayerZIndex,
  type PortalLayer,
  type PortalProps,
} from '$lib/components/ui/portal-layers';
import PortalTestHost from './PortalTestHost.svelte';

function parseTokenLayers(): Map<string, number> {
  const css = readFileSync(resolve(process.cwd(), 'src/lib/styles/tokens.css'), 'utf8');
  const tokens = new Map<string, number>();
  for (const match of css.matchAll(/(--layer-[a-z-]+):\s*(\d+)\s*;/g)) {
    tokens.set(match[1], Number.parseInt(match[2], 10));
  }
  return tokens;
}

function evaluateLayerExpression(expression: string, tokens: Map<string, number>): number {
  const varMatch = expression.match(/^var\((--layer-[a-z-]+)\)$/);
  if (varMatch) {
    const value = tokens.get(varMatch[1]);
    if (value === undefined) throw new Error(`Missing CSS token ${varMatch[1]}`);
    return value;
  }
  const calcMatch = expression.match(/^calc\(var\((--layer-[a-z-]+)\)\s*([+-])\s*(\d+)\)$/);
  if (calcMatch) {
    const base = tokens.get(calcMatch[1]);
    if (base === undefined) throw new Error(`Missing CSS token ${calcMatch[1]}`);
    const delta = Number.parseInt(calcMatch[3], 10);
    return calcMatch[2] === '+' ? base + delta : base - delta;
  }
  throw new Error(`Unsupported layer expression: ${expression}`);
}

describe('Portal', () => {
  afterEach(() => {
    cleanup();
    document.body.innerHTML = '';
  });

  it('defaults to the popover layer and mounts into document.body', () => {
    const { container } = render(PortalTestHost, { props: { label: 'Default portal' } });

    const child = screen.getByTestId('portal-child');
    const portalContainer = child.closest('.portal-container') as HTMLElement | null;

    expect(container.contains(child)).toBe(false);
    expect(document.body.contains(child)).toBe(true);
    expect(portalContainer).toBeTruthy();
    expect(portalContainer?.dataset.portalLayer).toBe('popover');
    expect(portalContainer?.style.zIndex).toBe('var(--layer-popover)');
    expect(portalContainer?.style.position).toBe('relative');
  });

  it.each(Object.entries(PORTAL_LAYER_Z_INDEX) as [PortalLayer, string][])(
    'maps layer %s to %s',
    (layer, expectedZIndex) => {
      render(PortalTestHost, { props: { layer } });

      const portalContainer = screen
        .getByTestId('portal-child')
        .closest('.portal-container') as HTMLElement | null;

      expect(portalContainer?.dataset.portalLayer).toBe(layer);
      expect(portalContainer?.style.zIndex).toBe(expectedZIndex);
    },
  );

  it('updates z-index and data-portal-layer reactively when layer changes', async () => {
    const { rerender } = render(PortalTestHost, { props: { layer: 'popover' } });
    const portalContainer = screen
      .getByTestId('portal-child')
      .closest('.portal-container') as HTMLElement;

    expect(portalContainer.dataset.portalLayer).toBe('popover');
    expect(portalContainer.style.zIndex).toBe('var(--layer-popover)');

    await rerender({ layer: 'tooltip' });

    expect(portalContainer.dataset.portalLayer).toBe('tooltip');
    expect(portalContainer.style.zIndex).toBe('var(--layer-tooltip)');
  });

  it('mounts into a custom target element and removes the container on unmount', () => {
    const customTarget = document.createElement('div');
    customTarget.id = 'custom-portal-target';
    document.body.appendChild(customTarget);

    const { unmount } = render(PortalTestHost, {
      props: { target: '#custom-portal-target', layer: 'modal' },
    });

    const child = screen.getByTestId('portal-child');
    expect(customTarget.contains(child)).toBe(true);
    expect(customTarget.querySelector('.portal-container')).toBeTruthy();

    unmount();

    expect(customTarget.querySelector('.portal-container')).toBeNull();
  });

  it('rejects unknown runtime layer values instead of applying arbitrary z-index values', () => {
    expect(() => resolvePortalLayerZIndex('100' as unknown as PortalLayer)).toThrow(
      /Invalid Portal layer/,
    );
    expect(() => resolvePortalLayerZIndex(100 as unknown as PortalLayer)).toThrow(
      /Invalid Portal layer/,
    );
  });

  it('maintains strict stacking hierarchy against tokens.css with popovers below modals', () => {
    const tokens = parseTokenLayers();
    const orderedLayers: PortalLayer[] = [
      'chrome',
      'connection-overlay',
      'toast',
      'popover',
      'popover-submenu',
      'modal',
      'lightbox',
      'tooltip',
      'drag-overlay',
    ];

    expect(Object.keys(PORTAL_LAYER_Z_INDEX).sort()).toEqual([...orderedLayers].sort());

    const resolved = orderedLayers.map((layer) => ({
      layer,
      z: evaluateLayerExpression(PORTAL_LAYER_Z_INDEX[layer], tokens),
    }));

    for (let index = 1; index < resolved.length; index += 1) {
      expect(resolved[index].z).toBeGreaterThan(resolved[index - 1].z);
    }

    const byLayer = Object.fromEntries(resolved.map((entry) => [entry.layer, entry.z]));
    expect(byLayer.popover).toBeLessThan(byLayer.modal);
    expect(byLayer['popover-submenu']).toBeLessThan(byLayer.modal);
    expect(byLayer['connection-overlay']).toBeLessThan(byLayer.modal);
    expect(byLayer.lightbox).toBeGreaterThan(byLayer.modal);
    expect(byLayer.lightbox).toBeLessThan(byLayer.tooltip);
  });

  it('enforces semantic layer prop types at compile time', () => {
    const validPopover: Omit<PortalProps, 'children'> = { layer: 'popover' };
    const validSubmenu: Omit<PortalProps, 'children'> = { layer: 'popover-submenu' };
    const validModal: Omit<PortalProps, 'children'> = { layer: 'modal' };
    const validLightbox: Omit<PortalProps, 'children'> = { layer: 'lightbox' };
    expect([validPopover, validSubmenu, validModal, validLightbox]).toHaveLength(4);

    // @ts-expect-error Portal no longer accepts raw numeric zIndex
    const rawNumericZIndex: Omit<PortalProps, 'children'> = { zIndex: 100 };
    // @ts-expect-error Portal no longer accepts raw string zIndex
    const rawStringZIndex: Omit<PortalProps, 'children'> = { zIndex: 'var(--layer-popover)' };
    // @ts-expect-error Portal layer rejects numeric values
    const numericLayer: Omit<PortalProps, 'children'> = { layer: 100 };
    // @ts-expect-error Portal layer rejects arbitrary strings
    const arbitraryLayer: Omit<PortalProps, 'children'> = { layer: '9999' };
    expect([rawNumericZIndex, rawStringZIndex, numericLayer, arbitraryLayer]).toHaveLength(4);
  });
});
