import {
  faAt,
  faChartLine,
  faCog,
  faCommentDots,
  faFile,
  faFileAlt,
  faFolderOpen,
  faFolderTree,
  faGlobe,
  faPaperclip,
  faPlay,
  faTerminal,
  faWandMagicSparkles,
} from '@fortawesome/free-solid-svg-icons';
import { m } from '$shared/paraglide/messages.js';
import { desktopShells } from '$shared/desktop-views';

export const viewCommands = desktopShells.flatMap((view) =>
  view.commands
    ? (['toggle', 'open'] as const).map((action) => ({
        id: `${action}-${view.id}`,
        viewId: view.id,
        action,
        get label() {
          return view.commands![action]();
        },
        icon: faCommentDots,
        shortcut: '',
      }))
    : [],
);

export const COMMAND_PALETTE_COMMANDS = [
  {
    id: 'new-workspace',
    get label() {
      return m.lib_commandPalette_newWorkspace_command();
    },
    get pillLabel() {
      return m.lib_commandPalette_workspace_pill();
    },
    icon: faFolderOpen,
    shortcut: '⌘T',
  },
  {
    id: 'settings',
    get label() {
      return m.lib_commandPalette_settings_command();
    },
    icon: faCog,
    shortcut: '⌘,',
  },
  {
    id: 'new-agent',
    get label() {
      return m.lib_commandPalette_newAgentChat_command();
    },
    get pillLabel() {
      return m.lib_commandPalette_agentChat_pill();
    },
    icon: faCommentDots,
  },
  {
    id: 'group-tabs-by-project',
    get label() {
      return m.layout_workspaceTabGroup_groupByProject_label();
    },
    icon: faFolderTree,
  },
  {
    id: 'new-terminal',
    get label() {
      return m.lib_commandPalette_newTerminal_command();
    },
    get pillLabel() {
      return m.lib_commandPalette_terminal_pill();
    },
    icon: faTerminal,
  },
  {
    id: 'new-note',
    get label() {
      return m.lib_commandPalette_newNote_command();
    },
    get pillLabel() {
      return m.lib_commandPalette_note_pill();
    },
    icon: faFileAlt,
  },
  {
    id: 'new-file',
    get label() {
      return m.lib_commandPalette_newFile_command();
    },
    get pillLabel() {
      return m.lib_commandPalette_file_pill();
    },
    icon: faFile,
    shortcut: '⌘N',
  },
  {
    id: 'open-url',
    get label() {
      return m.lib_commandPalette_openUrl_command();
    },
    icon: faGlobe,
  },
  {
    id: 'show-onboarding',
    get label() {
      return m.lib_commandPalette_showOnboarding_command();
    },
    icon: faPlay,
  },
  {
    id: 'enhance-prompt',
    get label() {
      return m.chat_richInput_enhancePrompt_label();
    },
    icon: faWandMagicSparkles,
    shortcut: '⌘/',
  },
  {
    id: 'attach-context',
    get label() {
      return m.lib_commandPalette_attachContext_command();
    },
    icon: faAt,
    shortcut: '@',
  },
  {
    id: 'attach-files',
    get label() {
      return m.chat_richInput_attachFiles_label();
    },
    icon: faPaperclip,
    shortcut: '⇧⌘A',
  },
  {
    id: 'open-dev-console',
    get label() {
      return m.devConsole_title_label();
    },
    icon: faTerminal,
    shortcut: '',
  },
  ...viewCommands,
  {
    id: 'open-hud',
    get label() {
      return m.lib_commandPalette_openHud_command();
    },
    icon: faPlay,
    shortcut: '⇧⌘H',
  },
  {
    id: 'open-usage-stats',
    get label() {
      return m.lib_commandPalette_openUsageStats_command();
    },
    icon: faChartLine,
    shortcut: '⇧⌘U',
  },
];
