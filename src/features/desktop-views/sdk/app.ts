import { common } from './common';
import * as ui from './ui';
import * as state from './state';
import * as platform from './platform';
import * as assistant from './assistant';
import * as workspace from './workspace';
import * as home from './home';
import * as navigation from './navigation';
export const sdk = {
  ...common,
  frameOnly: false,
  '$features/desktop-views/sdk/ui': ui,
  '$features/desktop-views/sdk/state': state,
  '$features/desktop-views/sdk/platform': platform,
  '$features/desktop-views/sdk/assistant': assistant,
  '$features/desktop-views/sdk/workspace': workspace,
  '$features/desktop-views/sdk/home': home,
  '$features/desktop-views/sdk/navigation': navigation,
};
