<script lang="ts" module>
  import type { IconDefinition } from '@fortawesome/free-solid-svg-icons';
  import type { Snippet } from 'svelte';
  import type { InstalledEditor } from '$store/renderer/slices/external-editors/external-editors-slice';

  /**
   * Additional menu action that can be added to the workspace actions menu
   */
  export interface MenuAction {
    id: string;
    label: string;
    icon?: IconDefinition;
    /** Custom icon snippet (takes priority over `icon` if both are provided) */
    iconSnippet?: Snippet;
    editor?: InstalledEditor;
    onClick: () => void;
    dividerBefore?: boolean;
    variant?: 'default' | 'destructive';
    shortcut?: string;
    /** Current value shown after the label, such as a submenu's selection. */
    detail?: string;
    detailTone?: 'danger';
    /** Marks the item as active/selected (renders a check indicator). */
    checked?: boolean;
    /** `switch` for an on/off setting; checked items otherwise draw a check. */
    indicator?: 'check' | 'switch';
    /** `false` keeps the menu open after selection, e.g. for a switch. */
    closeOnSelect?: boolean;
    disabled?: boolean;
    /** Why the item is unavailable; disables it and shows below the label. */
    disabledReason?: string;
    /** Child menu items; `onClick` is ignored when set. */
    submenu?: MenuAction[];
    /** Passive explanation shown below the submenu's choices. */
    note?: string;
    /** Checked submenu children are one exclusive radio selection; commands stay separate. */
    selection?: 'single';
  }
</script>

<script lang="ts">
  import type { IconWeight } from 'phosphor-svelte';
  import { invoke } from '$lib/electron-bridge';
  import { openGitXcodeRequested } from '$store/renderer/slices/git/git-slice';
  import { fetchEditors } from '$store/renderer/slices/external-editors/external-editors-slice';
  import { selectInstalledEditorsFiltered } from '$store/renderer/slices/external-editors/external-editors-selectors';
  import { selectIsWorkspaceHostLocal } from '$store/renderer/slices/workspace/workspace-selectors';

  import { createLogger } from '$lib/utils/client-logger';
  import { isAbsolutePath, toNativePath } from '$lib/utils/path-utils';
  import { hasCapability } from '$lib/utils/platform-capabilities';
  import { dispatchWindowEvent } from '$lib/utils/window-events';
  import { m } from '$shared/paraglide/messages.js';
  import {
    faBoxArchive,
    faBoxOpen,
    faCopy,
    faFile,
    faTrash,
    faUpRightFromSquare,
  } from '@fortawesome/free-solid-svg-icons';
  import { onDestroy, onMount } from 'svelte';
  import { writable } from 'svelte/store';
  import { notify } from '$lib/components/patterns/notify';
  import { withToastCountdown } from '$lib/components/patterns/notify';
  import WorkspaceActionItems from './WorkspaceActionItems.svelte';
  import { store as appStore } from '$store/renderer/store';

  interface Props {
    /** Menu layouts nest app choices while keeping copy actions at the root. */
    layout?: 'list' | 'submenu' | 'menu' | 'editors-submenu';
    iconWeight?: IconWeight;
    filePath?: string;
    workspaceId?: string;
    isDirectory?: boolean;
    onDelete?: () => void;
    onArchive?: () => void;
    onUnarchive?: () => void;
    isArchived?: boolean;
    onClose?: () => void;
    showDeleteOption?: boolean;
    showArchiveOption?: boolean;
    showPathCopy?: boolean;
    showFileNameCopy?: boolean;
    showFileActions?: boolean;
    workspaceFolderPath?: string;
    isDiff?: boolean;
    isWorkspaceRoot?: boolean;
    additionalActions?: MenuAction[];
    /** Actions listed before the file actions; `additionalActions` follow them. */
    leadingActions?: MenuAction[];
    /** Show delete file option for files (not directories) */
    showDeleteFileOption?: boolean;
    /** Callback after file is deleted */
    onFileDeleted?: () => void;
  }

  let {
    layout = 'list',
    iconWeight,
    filePath = '',
    workspaceId = '',
    isDirectory = true,
    onDelete = undefined,
    onArchive = undefined,
    onUnarchive = undefined,
    isArchived = false,
    onClose = undefined,
    showDeleteOption = true,
    showArchiveOption = false,
    showPathCopy = true,
    showFileNameCopy = false,
    showFileActions = true,
    workspaceFolderPath = '',
    isDiff = false,
    isWorkspaceRoot = false,
    additionalActions = [],
    leadingActions = [],
    showDeleteFileOption = false,
    onFileDeleted = undefined,
  }: Props = $props();

  const logger = createLogger('WorkspaceActionsMenu');

  // Menu selection can destroy this component before an async action finishes.
  // Do not read snippet-owned callbacks after teardown or close a reopened menu.
  let destroyed = false;
  onDestroy(() => {
    destroyed = true;
  });

  function closeMenu() {
    if (!destroyed) onClose?.();
  }

  // External editors / "Choose app" are Electron-only; on web only copy
  // actions are offered.
  const canOpenExternalEditors = hasCapability('externalEditors');

  // Mirror the workspaceId prop into a store so the selectors below re-run
  // when it changes.
  // svelte-ignore state_referenced_locally - intentional initial capture; the $effect below syncs later changes
  const workspaceIdStore = writable(workspaceId);
  $effect(() => {
    workspaceIdStore.set(workspaceId);
  });

  const installedEditors$ = selectInstalledEditorsFiltered(workspaceIdStore);

  // Editors arrive priority-sorted; expose every installed editor and rely on
  // "Choose app" for applications that are not installed or enabled.
  const visibleEditors = $derived($installedEditors$);

  // "Choose app" shows a LOCAL app picker against a workspace file path, so
  // like the editor list above it, it must disappear when the daemon is
  // remote (monorepo#883) or the workspace checkout is remote (monorepo#2171).
  // Same gate as selectInstalledEditorsFiltered.
  const isWorkspaceHostLocal$ = selectIsWorkspaceHostLocal(workspaceIdStore);

  let resolvedPath: string = $state('');
  let resolvedFolderPath: string = $state('');
  let isDeletingFile = $state(false);

  // Fetch installed editors when component mounts
  onMount(() => {
    appStore.dispatch(fetchEditors());
  });

  // Get installed editors for dynamic menu

  // Resolve the absolute path
  $effect(() => {
    if (filePath && workspaceId) {
      invoke<any>('workspace:get', { id: workspaceId })
        .then((result) => {
          // Check if result exists and has valid data (not archived/deleted)
          if (result && result.success && result.data) {
            const workspace = result.data;
            const workspaceRoot =
              workspace.worktreePath || workspace.repositoryPath || workspace.path;
            const workspacePath =
              workspaceFolderPath === '__WORKSPACE_ROOT__'
                ? workspaceRoot
                : workspaceFolderPath || workspaceRoot;

            if (workspacePath) {
              const normalizedWorkspacePath = workspacePath.replace(/\\/g, '/');
              if (isWorkspaceRoot) {
                resolvedPath = normalizedWorkspacePath;
              } else if (isAbsolutePath(filePath)) {
                resolvedPath = filePath.replace(/\\/g, '/');
              } else {
                resolvedPath = `${normalizedWorkspacePath}/${filePath}`.replace(/\/+/g, '/');
              }
              resolvedFolderPath = normalizedWorkspacePath;
              logger.info('[WorkspaceActionsMenu] Resolved file path:', {
                filePath,
                workspacePath,
                resolvedPath,
              });
            } else {
              resolvedPath = filePath;
              resolvedFolderPath = '';
              // Only warn if workspace exists but has no path (not for deleted workspaces)
              if (workspace.status !== 'archived' && workspace.status !== 'deleted') {
                logger.warn('[WorkspaceActionsMenu] No workspace path found:', workspace);
              }
            }
          } else {
            resolvedPath = filePath;
            resolvedFolderPath = '';
            // Don't warn for archived/deleted workspaces
            if (result?.error && !result.error.includes('not found')) {
              logger.warn('[WorkspaceActionsMenu] Workspace not available:', result);
            }
          }
        })
        .catch((error) => {
          resolvedPath = filePath;
          resolvedFolderPath = '';
          // Only log error if it's not a "not found" error (which is expected for deleted workspaces)
          if (!error?.message?.includes('not found')) {
            logger.error('[WorkspaceActionsMenu] Failed to resolve path:', error);
          }
        });
    } else {
      resolvedPath = filePath;
      logger.info('[WorkspaceActionsMenu] Using filePath directly:', {
        filePath,
        workspaceId,
      });
    }
  });

  async function openInVSCode() {
    if (!resolvedPath) {
      logger.warn('[WorkspaceActionsMenu] No resolved path for VSCode');
      return;
    }
    try {
      // If this is a diff view, open VSCode with the file in git context
      if (isDiff && !isDirectory) {
        logger.info('[WorkspaceActionsMenu] Opening diff in VSCode:', { resolvedPath });

        // Open VSCode with the repository context so it can show git diffs natively
        // Users can then:
        // 1. Click on the gutter indicators (colored bars on line numbers) to see inline diffs
        // 2. Use Ctrl/Cmd+Shift+G to open Source Control panel
        // 3. Use Command Palette > "Git: Open Changes" to see the full diff
        await invoke('vscode:open-git-diff', {
          filePath: resolvedPath,
          workspacePath: resolvedFolderPath || undefined,
        });
        closeMenu();
        return;
      }

      // Regular file/folder opening
      let pathToOpen: string | { folder: string; file: string } = resolvedPath;

      // Always prefer opening with workspace context when available
      if (resolvedFolderPath) {
        if (!isDirectory && !isWorkspaceRoot) {
          // For files, always open the workspace folder first, then the file
          // This ensures VSCode opens in the correct workspace context
          pathToOpen = { folder: resolvedFolderPath, file: resolvedPath };
        } else {
          // For directories or workspace root, just open the folder
          pathToOpen = resolvedFolderPath;
        }
      } else if (!isDirectory) {
        // Fallback: if no workspace folder but we have a file, try to derive the workspace
        // from the file path (go up to find .git directory or use parent directory)
        // Handle both forward and backward slashes for cross-platform compatibility
        const separator = resolvedPath.includes('\\') ? '\\' : '/';
        const pathParts = resolvedPath.split(separator);
        if (pathParts.length > 1) {
          // Use parent directory as workspace
          const parentDir = pathParts.slice(0, -1).join(separator);
          pathToOpen = { folder: parentDir, file: resolvedPath };
        }
      }

      await invoke('vscode:open', pathToOpen);
      closeMenu();
    } catch (error) {
      logger.error('Failed to open in VSCode:', error);
      // i18n-ignore (brand name)
      notify.error(
        error instanceof Error
          ? error.message
          : m.ui_workspaceActions_openFailed_error({ name: 'VS Code' }),
      );
    }
  }

  async function openInJetBrains() {
    if (!resolvedPath) {
      logger.warn('[WorkspaceActionsMenu] No resolved path for JetBrains');
      return;
    }
    try {
      // If we have a resolved folder path, open the workspace folder with the file
      // Otherwise just open the file/folder
      let pathToOpen: string | { folder: string; file: string } = resolvedPath;

      if (resolvedFolderPath && !isDirectory) {
        // For files with a workspace folder, pass both folder and file
        pathToOpen = { folder: resolvedFolderPath, file: resolvedPath };
      } else if (resolvedFolderPath) {
        // For directories, just open the workspace folder
        pathToOpen = resolvedFolderPath;
      }

      await invoke('jetbrains:open', pathToOpen);
      closeMenu();
    } catch (error) {
      logger.error('Failed to open in JetBrains:', error);
      // i18n-ignore (brand name)
      notify.error(
        error instanceof Error
          ? error.message
          : m.ui_workspaceActions_openFailed_error({ name: 'JetBrains' }),
      );
    }
  }

  async function openInXcode() {
    if (!resolvedPath) {
      logger.warn('[WorkspaceActionsMenu] No resolved path for Xcode');
      return;
    }
    try {
      if (workspaceId && resolvedFolderPath) {
        appStore.dispatch(
          openGitXcodeRequested(
            workspaceId,
            resolvedFolderPath,
            isDirectory ? undefined : resolvedPath,
          ),
        );
        closeMenu();
        return;
      }

      // If we have a resolved folder path, open the workspace folder with the file
      // Otherwise just open the file/folder
      let pathToOpen: string | { folder: string; file?: string; changedFiles?: string[] } =
        resolvedPath;

      if (resolvedFolderPath && !isDirectory) {
        // For files with a workspace folder, pass both folder and file
        pathToOpen = {
          folder: resolvedFolderPath,
          file: resolvedPath,
        };
      } else if (resolvedFolderPath) {
        // For directories, just open the workspace folder with changed files for smart detection
        pathToOpen = {
          folder: resolvedFolderPath,
        };
      }

      await invoke('xcode:open', pathToOpen);
      closeMenu();
    } catch (error) {
      logger.error('Failed to open in Xcode:', error);
      // i18n-ignore (brand name)
      notify.error(
        error instanceof Error
          ? error.message
          : m.ui_workspaceActions_openFailed_error({ name: 'Xcode' }),
      );
    }
  }

  /**
   * Generic handler for opening in any editor based on its handler type
   */
  async function openInEditor(editor: { id: string; appName: string; handlerType: string }) {
    logger.info('[WorkspaceActionsMenu] openInEditor called', {
      editorId: editor.id,
      appName: editor.appName,
      handlerType: editor.handlerType,
      resolvedPath,
      isDirectory,
    });

    if (!resolvedPath) {
      logger.warn('[WorkspaceActionsMenu] openInEditor: No resolved path, aborting');
      return;
    }

    const targetPath = isDirectory
      ? resolvedPath
      : resolvedPath.substring(0, resolvedPath.lastIndexOf('/'));

    logger.info(
      `[WorkspaceActionsMenu] openInEditor: targetPath=${targetPath}, handlerType=${editor.handlerType}`,
    );

    try {
      switch (editor.handlerType) {
        case 'finder':
          logger.info('[WorkspaceActionsMenu] openInEditor: Invoking shell:showItemInFolder');
          await invoke('shell:showItemInFolder', { path: targetPath });
          break;
        case 'vscode':
          logger.info('[WorkspaceActionsMenu] openInEditor: Delegating to openInVSCode');
          await openInVSCode();
          return; // openInVSCode already handles onClose
        case 'jetbrains':
          logger.info('[WorkspaceActionsMenu] openInEditor: Delegating to openInJetBrains');
          await openInJetBrains();
          return; // openInJetBrains already handles onClose
        case 'xcode':
          logger.info('[WorkspaceActionsMenu] openInEditor: Delegating to openInXcode');
          await openInXcode();
          return; // openInXcode already handles onClose
        case 'generic':
        default: {
          // Use the editor ID to open via the external-editors handler
          logger.info(
            // i18n-ignore (log line)
            `[WorkspaceActionsMenu] openInEditor: Invoking external-editors:open for ${editor.id}`,
          );
          const result = await invoke('external-editors:open', {
            editorId: editor.id,
            path: targetPath,
          });
          logger.info('[WorkspaceActionsMenu] openInEditor: external-editors:open result', result);
          break;
        }
      }
      closeMenu();
    } catch (error) {
      logger.error(`[WorkspaceActionsMenu] Failed to open in ${editor.appName}:`, error);
      notify.error(
        error instanceof Error
          ? error.message
          : m.ui_workspaceActions_openFailed_error({ name: editor.appName }),
      );
    }
  }

  /**
   * Open with a user-selected app (shows file picker)
   */
  async function openWithOther() {
    if (!resolvedPath) {
      logger.warn('No resolved path for openWithOther');
      return;
    }

    try {
      // Determine what path to open
      let pathToOpen = resolvedPath;

      // For files, we might want to open the containing folder
      // depending on the app, but for now just open the file/folder directly
      if (isDirectory && resolvedFolderPath) {
        pathToOpen = resolvedFolderPath;
      }

      const result = await invoke<{ success: boolean; appName?: string; error?: string }>(
        'external-editors:open-with-other',
        { path: pathToOpen },
      );

      if (!result?.success) {
        // User cancelled or error - don't log/toast for a user cancel; surface
        // every other failure (bridge-absent, spawn error) as a toast so the
        // action fails loudly instead of silently no-oping.
        // i18n-ignore (IPC sentinel string from the main process, not UI copy)
        if (result?.error !== 'No application selected') {
          logger.error('Failed to open with other app:', result?.error);
          notify.error(result?.error || m.ui_workspaceActions_openOtherFailed_error());
        }
        return;
      }

      closeMenu();
    } catch (error) {
      logger.error('Failed to open with other app:', error);
      notify.error(
        error instanceof Error ? error.message : m.ui_workspaceActions_openOtherFailed_error(),
      );
    }
  }

  async function copyAbsolutePath() {
    if (!resolvedPath) return;
    try {
      await navigator.clipboard.writeText(toNativePath(resolvedPath));
      closeMenu();
    } catch (error) {
      logger.error('Failed to copy path:', error);
    }
  }

  async function copyWorkspacePath() {
    if (!filePath) return;
    try {
      // If the path is already absolute and we have a workspace folder path,
      // make it relative to the workspace
      let pathToCopy = filePath.replace(/\\/g, '/');

      if (isAbsolutePath(filePath) && resolvedFolderPath) {
        // Convert absolute path to relative by removing the workspace prefix
        const workspacePrefix = resolvedFolderPath.endsWith('/')
          ? resolvedFolderPath
          : resolvedFolderPath + '/';

        if (pathToCopy.startsWith(workspacePrefix)) {
          pathToCopy = pathToCopy.slice(workspacePrefix.length);
        }
      }

      await navigator.clipboard.writeText(toNativePath(pathToCopy));
      closeMenu();
    } catch (error) {
      logger.error('Failed to copy workspace path:', error);
    }
  }

  async function copyFileName() {
    if (!filePath) return;
    try {
      const fileName = filePath.split(/[/\\]/).pop() || '';
      await navigator.clipboard.writeText(fileName);
      closeMenu();
    } catch (error) {
      logger.error('Failed to copy file name:', error);
    }
  }

  function handleDelete() {
    if (onDelete) {
      onDelete();
      closeMenu();
    }
  }

  async function handleDeleteFile() {
    if (!workspaceId || !resolvedPath || isDeletingFile) return;

    isDeletingFile = true;
    try {
      const fileName = filePath.split(/[/\\]/).pop() || 'file';
      const pathToDelete = resolvedPath;

      // Read file content before deleting so we can undo
      let savedContent = '';
      try {
        const readResult = await invoke<{
          success: boolean;
          data: { content: string; isBinary?: boolean };
        }>('file:read', { path: pathToDelete, workspaceId });
        savedContent = readResult?.data?.content ?? '';
      } catch {
        // If we can't read the file, proceed with delete but undo won't restore content
      }

      const result = await invoke<{ success: boolean; error?: string }>('file:delete', {
        path: pathToDelete,
        workspaceId,
      });

      if (result?.success) {
        onFileDeleted?.();
        closeMenu();

        const toastId = notify.warning(
          m.ui_workspaceActions_deletedFile_label({ name: fileName }),
          withToastCountdown({
            duration: 15000,
            action: {
              label: m.ui_workspaceActions_undo_label(),
              onClick: async () => {
                try {
                  await invoke('file:write', {
                    path: pathToDelete,
                    content: savedContent,
                    workspaceId,
                  });
                  dispatchWindowEvent('file:changed', {
                    workspaceId,
                    type: 'create',
                    filePath: pathToDelete,
                  });
                  notify.dismiss(toastId);
                } catch (err) {
                  logger.error('[WorkspaceActionsMenu] Failed to restore file', err);
                  notify.error(m.ui_workspaceActions_restoreFileFailed_error());
                }
              },
            },
          }),
        );
      } else {
        notify.error(
          m.ui_workspaceActions_deleteFileFailedDetail_error({
            error: result?.error || m.ui_workspaceActions_unknown_error(),
          }),
        );
      }
    } catch (err) {
      logger.error('[WorkspaceActionsMenu] Error deleting file', err);
      notify.error(m.ui_workspaceActions_deleteFileFailed_error());
    } finally {
      isDeletingFile = false;
    }
  }

  function handleArchive() {
    if (isArchived && onUnarchive) {
      onUnarchive();
      closeMenu();
    } else if (!isArchived && onArchive) {
      onArchive();
      closeMenu();
    }
  }

  const menuActions: MenuAction[] = $derived.by(() => {
    const additional = (actions: MenuAction[]): MenuAction[] =>
      actions.map((action) => ({
        ...action,
        submenu: action.submenu ? additional(action.submenu) : undefined,
        onClick: () => {
          action.onClick();
          if (action.closeOnSelect !== false) closeMenu();
        },
      }));
    const result: MenuAction[] = additional(leadingActions);
    if (showFileActions) {
      if (canOpenExternalEditors && $isWorkspaceHostLocal$) {
        result.push({
          id: 'open-in',
          label: m.ui_openCombo_openInApp_tooltip(),
          icon: faUpRightFromSquare,
          dividerBefore: result.length > 0,
          onClick: () => {},
          submenu: [
            ...visibleEditors.map((editor) => ({
              id: `editor:${editor.id}`,
              label: m.ui_workspaceActions_openIn_label({ name: editor.name }),
              editor,
              onClick: () => {
                void openInEditor(editor);
              },
            })),
            {
              id: 'choose-app',
              label: m.ui_workspaceActions_chooseApp_label(),
              icon: faUpRightFromSquare,
              onClick: () => {
                void openWithOther();
              },
            },
          ],
        });
      }
      if (showPathCopy)
        result.push({
          id: 'copy-absolute-path',
          label: m.ui_workspaceActions_copyAbsolutePath_label(),
          icon: faCopy,
          disabled: !resolvedPath,
          dividerBefore: result.length > 0,
          onClick: () => {
            void copyAbsolutePath();
          },
        });
      if (showPathCopy && !isWorkspaceRoot)
        result.push({
          id: 'copy-relative-path',
          label: m.ui_workspaceActions_copyRelativePath_label(),
          icon: faCopy,
          disabled: !filePath,
          onClick: () => {
            void copyWorkspacePath();
          },
        });
      if (showFileNameCopy && !isDirectory)
        result.push({
          id: 'copy-file-name',
          label: m.ui_workspaceActions_copyFileName_label(),
          icon: faFile,
          disabled: !filePath,
          onClick: () => {
            void copyFileName();
          },
        });
    }
    result.push(...additional(additionalActions));
    if (showArchiveOption && (onArchive || onUnarchive))
      result.push({
        id: 'archive-workspace',
        label: isArchived
          ? m.ui_workspaceActions_unarchiveSpace_label()
          : m.ui_workspaceActions_archiveSpace_label(),
        icon: isArchived ? faBoxOpen : faBoxArchive,
        dividerBefore: result.length > 0,
        onClick: handleArchive,
      });
    if (showDeleteOption && onDelete)
      result.push({
        id: 'delete-workspace',
        label: m.ui_workspaceActions_deleteSpace_label(),
        icon: faTrash,
        variant: 'destructive',
        dividerBefore: result.length > 0 && result.at(-1)?.id !== 'archive-workspace',
        onClick: handleDelete,
      });
    if (showDeleteFileOption && !isDirectory)
      result.push({
        id: 'delete-file',
        label: m.ui_workspaceActions_deleteFile_label(),
        icon: faTrash,
        variant: 'destructive',
        disabled: isDeletingFile || !resolvedPath || !workspaceId,
        dividerBefore: result.length > 0,
        onClick: () => {
          void handleDeleteFile();
        },
      });
    return result;
  });
</script>

<WorkspaceActionItems actions={menuActions} menu={layout !== 'list'} {iconWeight} />
