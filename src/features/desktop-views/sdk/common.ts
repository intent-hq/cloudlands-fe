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
  '$shared/paraglide/messages.js': {
    m: {
      bench_follow: m.bench_follow,
      bench_inbox: m.bench_inbox,
      bench_inbox_approval: m.bench_inbox_approval,
      bench_inbox_changed: m.bench_inbox_changed,
      bench_inbox_done: m.bench_inbox_done,
      bench_inbox_empty: m.bench_inbox_empty,
      bench_inbox_failed: m.bench_inbox_failed,
      bench_inbox_open: m.bench_inbox_open,
      bench_inbox_update: m.bench_inbox_update,
      bench_local: m.bench_local,
      bench_mark_workspace_read: m.bench_mark_workspace_read,
      bench_mute: m.bench_mute,
      bench_needsMe: m.bench_needsMe,
      bench_section_changed: m.bench_section_changed,
      bench_section_undo: m.bench_section_undo,
      bench_updates: m.bench_updates,
      chat_contextPicker_noResults_label: m.chat_contextPicker_noResults_label,
      chat_toolClassifier_renameWorkspace_label: m.chat_toolClassifier_renameWorkspace_label,
      chat_toolClassifier_rename_label: m.chat_toolClassifier_rename_label,
      devConsole_disconnected_label: m.devConsole_disconnected_label,
      devConsole_links_machine_label: m.devConsole_links_machine_label,
      home_assistant: m.home_assistant,
      home_attention_blocker: m.home_attention_blocker,
      home_attention_discussion: m.home_attention_discussion,
      home_attention_question: m.home_attention_question,
      home_attention_reply: m.home_attention_reply,
      home_attention_title: m.home_attention_title,
      home_board_empty_column: m.home_board_empty_column,
      home_filter_attention: m.home_filter_attention,
      home_filter_blocked: m.home_filter_blocked,
      home_filter_unread: m.home_filter_unread,
      home_integrations_all: m.home_integrations_all,
      home_search_workspaces: m.home_search_workspaces,
      home_status_blocked: m.home_status_blocked,
      home_status_complete: m.home_status_complete,
      home_status_failed: m.home_status_failed,
      home_status_pull_request: m.home_status_pull_request,
      home_tab_workspaces: m.home_tab_workspaces,
      home_workspaceLabel_dialog_title: m.home_workspaceLabel_dialog_title,
      home_workspaceLabel_error_reserved: m.home_workspaceLabel_error_reserved,
      home_workspaceLabel_error_tooLong: m.home_workspaceLabel_error_tooLong,
      home_workspaceLabel_menu_label: m.home_workspaceLabel_menu_label,
      home_workspaceLabel_new_label: m.home_workspaceLabel_new_label,
      home_workspaceLabel_remove_label: m.home_workspaceLabel_remove_label,
      hud_backendMenu_openFailed_error: m.hud_backendMenu_openFailed_error,
      hud_system_workspacesLoading_label: m.hud_system_workspacesLoading_label,
      layout_activeCard_pinned_header: m.layout_activeCard_pinned_header,
      layout_allCard_noRepository_label: m.layout_allCard_noRepository_label,
      layout_panelLayout_ariaLabel: m.layout_panelLayout_ariaLabel,
      layout_resizable_dragToResize_tooltip: m.layout_resizable_dragToResize_tooltip,
      layout_resizable_resizePanel_ariaLabel: m.layout_resizable_resizePanel_ariaLabel,
      layout_sidebarNav_settings_label: m.layout_sidebarNav_settings_label,
      layout_sidebarPanel_searchWorkspaces_ariaLabel:
        m.layout_sidebarPanel_searchWorkspaces_ariaLabel,
      layout_workspaceTabGroup_groupByProject_label:
        m.layout_workspaceTabGroup_groupByProject_label,
      layout_workspaceTabStrip_untitled_label: m.layout_workspaceTabStrip_untitled_label,
      menu_new_browser: m.menu_new_browser,
      menu_new_workspace: m.menu_new_workspace,
      settings_sidebar_agents_label: m.settings_sidebar_agents_label,
      terminal_quakeOverlay_newTerminal_ariaLabel: m.terminal_quakeOverlay_newTerminal_ariaLabel,
      ui_shortcuts_search_label: m.ui_shortcuts_search_label,
      workspace_card_markAsRead_label: m.workspace_card_markAsRead_label,
      workspace_card_pin_ariaLabel: m.workspace_card_pin_ariaLabel,
      workspace_card_unpin_ariaLabel: m.workspace_card_unpin_ariaLabel,
      workspace_client_updateFailed_error: m.workspace_client_updateFailed_error,
      workspace_loader_errorLoading_title: m.workspace_loader_errorLoading_title,
    },
  },
  '$features/desktop-views/sdk/contracts': contracts,
  '$features/desktop-views/sdk/preferences': preferences,
  '$features/desktop-views/sdk/icons': icons,
};
