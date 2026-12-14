import * as svelte from 'svelte';
import * as store from 'svelte/store';
import * as reactivity from 'svelte/reactivity';
import 'svelte/internal/disclose-version';
import 'svelte/internal/init-operations';
// @ts-expect-error Svelte exposes its compiler runtime without a public TS declaration.
import * as client from 'svelte/internal/client';
import Fa from 'svelte-fa';
import { m } from '$shared/paraglide/messages.js';
import * as bench from '$shared/types/bench';
import { fonts } from './font-icons';
import * as contracts from './contracts';
import * as preferences from './preferences';
import * as icons from './icons';

export const common = {
  svelte,
  'svelte/store': store,
  'svelte/reactivity': reactivity,
  'svelte/internal/client': client,
  'svelte/internal/disclose-version': {},
  'svelte/internal/init-operations': {},
  'svelte-fa': Fa,
  '@fortawesome/free-solid-svg-icons': fonts,
  '$shared/types/bench': bench,
  '$shared/paraglide/messages.js': { m },
  '$features/desktop-views/sdk/contracts': contracts,
  '$features/desktop-views/sdk/preferences': preferences,
  '$features/desktop-views/sdk/icons': icons,
};
