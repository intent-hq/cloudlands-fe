import { getContext, setContext } from 'svelte';

const OPENED_UPDATE_BODY = Symbol('opened-update-body');

/** Marks content rendered inside an opened update card, whose header already names the source. */
export function provideOpenedUpdateBody(): void {
  setContext(OPENED_UPDATE_BODY, true);
}

export function isInsideOpenedUpdateBody(): boolean {
  return getContext<boolean | undefined>(OPENED_UPDATE_BODY) === true;
}
