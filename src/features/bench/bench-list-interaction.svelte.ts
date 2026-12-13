import { onDestroy } from 'svelte';
export function createListInteraction() {
  // A parked pointer or a focused row must not block startup results.
  let navigatingList = $state(false);
  let settleTimer: ReturnType<typeof setTimeout> | undefined;
  function holdList() {
    navigatingList = true;
    clearTimeout(settleTimer);
    settleTimer = setTimeout(() => {
      navigatingList = false;
    }, 750);
  }
  onDestroy(() => clearTimeout(settleTimer));
  return {
    holdList,
    get active() {
      return navigatingList;
    },
  };
}
