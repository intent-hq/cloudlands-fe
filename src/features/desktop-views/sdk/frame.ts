import { common } from './common';
import { Button } from '$lib/components/ui/button';
import { Input } from '$lib/components/ui/input';
import { Select } from '$lib/components/ui/select';
import { Tooltip } from '$lib/components/ui/tooltip';
import { WINDOW_TITLEBAR_HEIGHT_PX } from '$lib/components/layout/titlebar-geometry';
import {
  collectCustomWorkspaceLabels,
  isPinnedWorkspaceLabel,
} from '$store/renderer/slices/sidebar-nav/workspace-labels';
import { safeLocalStorage } from '$lib/utils/safe-storage';
export const sdk = {
  ...common,
  frameOnly: true,
  '$features/desktop-views/sdk/ui': {
    Button,
    Input,
    Select,
    Tooltip,
    WINDOW_TITLEBAR_HEIGHT_PX,
  },
  '$features/desktop-views/sdk/state': { collectCustomWorkspaceLabels, isPinnedWorkspaceLabel },
  '$features/desktop-views/sdk/platform': { safeLocalStorage },
};
