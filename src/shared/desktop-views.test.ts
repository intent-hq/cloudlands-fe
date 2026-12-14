import { describe, expect, it } from 'vitest';
import { desktopView, desktopViews, routeForView, viewFromRoute } from './desktop-views';

describe('desktop views', () => {
  it('falls back for unknown views', () => {
    expect(viewFromRoute('/?desktopView=unknown')).toBe('default');
    expect(desktopView('constructor').id).toBe('default');
    expect(viewFromRoute('/#?desktopView=unknown')).toBe('default');
  });

  it.each(desktopViews)('round trips $id without losing workspace navigation', ({ id }) => {
    const url = '/workspace/a?thread=one&thread=two#note';
    const route = routeForView(url, id);
    expect(viewFromRoute(route)).toBe(id);
    expect(routeForView(route, id)).toBe(route);
    expect(routeForView(route, 'default')).toBe(url);
  });

  it('clears conflicting view parameters and preserves untouched routes', () => {
    expect(routeForView('/?desktopView=x#foo', 'default')).toBe('/#foo');
    expect(routeForView('/?q=a%20b', 'default')).toBe('/?q=a%20b');
  });
});
