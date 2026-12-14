import { getContext, setContext } from 'svelte';
import { desktopView, type DesktopView } from '$shared/desktop-views';

export const desktopViewContext = Symbol('desktop-view');

export function provideDesktopView(read: () => DesktopView) {
  setContext(desktopViewContext, read);
}

export function useDesktopView(): () => DesktopView {
  return getContext<() => DesktopView>(desktopViewContext) ?? (() => desktopView());
}
