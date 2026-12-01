/**
 * Renderer IPC bridge installer barrel.
 *
 * Importing this module installs the bridge-less renderer handlers required by
 * clients that still invoke Electron-shaped channels in web/mock mode. Domain
 * hydration and business subscriptions are owned by the root sagas.
 */
import './workspaces-seeder';
import './agent-ipc-bridge-seeder';
import './backend-status-bridge-seeder';
import './connections-bridge-seeder';
import './forwarded-channels-seeder';
import './build-info-seeder';
import './guest-sessions-bridge-seeder';
import './remote-machines-bridge-seeder';
import './presence-bridge-seeder';
import './host-bridge-seeder';
import './git-bridge-seeder';
import './file-bridge-seeder';
import './repo-config-bridge-seeder';
import './provider-status-bridge-seeder';
import './user-mcp-bridge-seeder';
import './shell-reveal-bridge-seeder';
import './model-catalog-bridge-seeder';
import './integrations-bridge-seeder';
import './terminals-scripts-seeder';
import './settings-legacy-bridge-seeder';
import './misc-ui-events-seeder';
import './panel-layout-bridge-seeder';
import './window-state-bridge-seeder';
import './power-bridge-seeder';
import './native-dialog-bridge-seeder';
import './voice-local-bridge-seeder';
import './notification-bridge-seeder';
import './workspace-summaries-bridge-seeder';
