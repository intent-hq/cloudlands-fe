/**
 * Intent Apps Slice (Labs)
 *
 * A read-through view of the app library that main owns: the library of the
 * daemon of this window's machine (`docs/protocol/methods/apps.md`). Main's reply or `intent-apps:changed`
 * push is the only thing that changes `library`; the renderer sends user
 * requests (install a package, approve, revoke, uninstall, open), and the saga carries
 * them and records their outcome here so the Settings dialogs can show it.
 */

import { createAction } from '@themislib/themis/utils/store/create-action';
import { createReducer } from '@themislib/themis/utils/store/create-reducer';
import {
  INTENT_APPS_OFF_STATE,
  type IntentAppAuditEntry,
  type IntentAppAuditPage,
  type IntentAppExecutionPolicy,
  type IntentAppInstallResult,
  type IntentAppScopes,
  type IntentAppsActionError,
  type IntentAppsState,
} from '$shared/intent-apps/intent-apps-types';

export type IntentAppsActionKind =
  'install' | 'approve' | 'revoke' | 'uninstall' | 'open' | 'close' | 'lab' | 'pick-folder';

/**
 * A package the user picked or dropped, uploaded to the window's machine and
 * checked with a dry run: the upload the install uses, the app it holds, and
 * whether installing it replaces an installed app of the same id.
 */
export interface IntentAppsPackageInstall {
  uploadId: string;
  replace: boolean;
  preview: IntentAppInstallResult;
  /** The install succeeded and ended the upload; only the approval is left. */
  installed: boolean;
}

export interface IntentAppsApproveRequest {
  appId: string;
  bundleHash: string;
  level: 1 | 2 | 3;
  features: string[];
  /** M3 (`intentAppsPrivileged: 1`): see "Approving scopes". */
  grantedScopes?: IntentAppScopes;
  executionPolicy?: IntentAppExecutionPolicy;
  riskAcknowledged?: boolean;
}

/** What the install review grants a checked package (its id and hash come from the check). */
export type IntentAppsPackageApproval = Omit<IntentAppsApproveRequest, 'appId' | 'bundleHash'>;

/** The audit log the library shows for one app (`app.audit.list`, newest first). */
interface IntentAppsAuditView {
  appId: string;
  entries: IntentAppAuditEntry[];
  nextCursor: string | null;
  loading: boolean;
  error: IntentAppsActionError | null;
}

/** A folder the native picker chose for a `$USER_PICK` entry of the install review. */
export interface IntentAppsFolderPick {
  /** The request it answers (the review ignores answers to older requests). */
  requestId: number;
  access: 'read' | 'write';
  path: string | null;
}

export interface IntentAppsSliceState {
  library: IntentAppsState;
  /** Main answered at least once. */
  loaded: boolean;
  /** The request in flight, with its app (null for install and the Labs switch). */
  busy: { kind: IntentAppsActionKind; appId: string | null } | null;
  /** The last failed request (cleared by the next request of the same kind). */
  failure: {
    kind: IntentAppsActionKind;
    appId: string | null;
    error: IntentAppsActionError;
  } | null;
  /** The checked package the install dialog shows; null when no install is under way. */
  packageInstall: IntentAppsPackageInstall | null;
  /** Icon data URLs by `<appId>@<bundleHash>` (null: the app has none or it did not load). */
  icons: Record<string, string | null>;
  /** The audit log on screen, or null. */
  audit: IntentAppsAuditView | null;
  /** The last answer of the folder picker of the install review. */
  folderPick: IntentAppsFolderPick | null;
  /**
   * The daemon's critical flags of the review's current selection
   * (`app.approve { dryRun: true }`), for the request with this `key`.
   */
  riskPreview: { key: string; pending: boolean; flags: string[] } | null;
  /**
   * Counts the Apps launcher requests from outside the window
   * (`intent --open-app-launcher`) that this renderer took; a change opens it.
   */
  launcherRequests: number;
}

const initialState: IntentAppsSliceState = {
  library: INTENT_APPS_OFF_STATE,
  loaded: false,
  busy: null,
  failure: null,
  packageInstall: null,
  icons: {},
  audit: null,
  folderPick: null,
  riskPreview: null,
  launcherRequests: 0,
};

export const intentAppsStateReceived = createAction<[state: IntentAppsState]>(
  'intentApps/stateReceived',
);
export const intentAppsLabRequested = createAction<[enabled: boolean]>('intentApps/labRequested');
export const intentAppsRefreshRequested = createAction('intentApps/refreshRequested');
/** "Install app…": the native picker for a package file or a folder. */
export const intentAppPackagePickRequested = createAction('intentApps/packagePickRequested');
/** A package path from the picker or a drop: check it with a dry run. */
export const intentAppPackageChosen = createAction<[path: string]>('intentApps/packageChosen');
/** Install the checked package and approve it with this grant. */
export const intentAppPackageInstallRequested = createAction<[approval: IntentAppsPackageApproval]>(
  'intentApps/packageInstallRequested',
);
/** The checked package is installed (its upload is used up); the review keeps the approval. */
export const intentAppPackageInstalled = createAction<[uploadId: string]>(
  'intentApps/packageInstalled',
);
/** Close the install review; a package that was not installed is discarded. */
export const intentAppPackageDismissed = createAction<[uploadId: string | null]>(
  'intentApps/packageDismissed',
);
export const intentAppApproveRequested = createAction<[request: IntentAppsApproveRequest]>(
  'intentApps/approveRequested',
);
export const intentAppRevokeRequested = createAction<[appId: string]>('intentApps/revokeRequested');
export const intentAppUninstallRequested = createAction<[appId: string]>(
  'intentApps/uninstallRequested',
);
export const intentAppOpenRequested = createAction<[appId: string]>('intentApps/openRequested');
/** The Apps launcher's Stop: close the app's window. */
export const intentAppCloseRequested = createAction<[appId: string]>('intentApps/closeRequested');
/** The native folder picker for a `$USER_PICK` entry of the install review. */
export const intentAppFolderPickRequested = createAction<
  [requestId: number, access: 'read' | 'write']
>('intentApps/folderPickRequested');
export const intentAppFolderPicked =
  createAction<[pick: IntentAppsFolderPick]>('intentApps/folderPicked');
/** Show the audit log of an app (first page), or the next page with `cursor`. */
export const intentAppAuditRequested = createAction<[appId: string, cursor: string | null]>(
  'intentApps/auditRequested',
);
export const intentAppAuditReceived = createAction<
  [appId: string, page: IntentAppAuditPage, append: boolean]
>('intentApps/auditReceived');
export const intentAppAuditFailed =
  createAction<[appId: string, error: IntentAppsActionError]>('intentApps/auditFailed');
export const intentAppAuditClosed = createAction('intentApps/auditClosed');
/** Ask the daemon for the flags of a proposed grant (a dry run; nothing is stored). */
/**
 * Ask the daemon for the flags of a proposed grant (a dry run; nothing is stored).
 * An installed app uses `app.approve { dryRun }`; a checked package that is not
 * installed yet uses `app.install { dryRun, previewGrant }` on its upload.
 */
export const intentAppRiskPreviewRequested = createAction<
  [
    key: string,
    request: IntentAppsApproveRequest,
    packageUpload: { uploadId: string; replace: boolean } | null,
  ]
>('intentApps/riskPreviewRequested');
/** The dry run answered; `flags` is empty when it failed (the host estimate stands). */
export const intentAppRiskPreviewReceived = createAction<[key: string, flags: string[]]>(
  'intentApps/riskPreviewReceived',
);

/** Saga → reducer: a request started, succeeded or failed. */
export const intentAppsActionStarted = createAction<
  [kind: IntentAppsActionKind, appId: string | null]
>('intentApps/actionStarted');
export const intentAppsActionFinished = createAction('intentApps/actionFinished');
export const intentAppsActionFailed =
  createAction<[kind: IntentAppsActionKind, appId: string | null, error: IntentAppsActionError]>(
    'intentApps/actionFailed',
  );
export const intentAppPackageChecked = createAction<[packageInstall: IntentAppsPackageInstall]>(
  'intentApps/packageChecked',
);
/** Main gave this renderer an Apps launcher request (`intent --open-app-launcher`). */
export const intentAppLauncherRequested = createAction('intentApps/launcherRequested');

export const intentAppIconReceived =
  createAction<[key: string, url: string | null]>('intentApps/iconReceived');

export const intentAppsReducer = createReducer<IntentAppsSliceState>(initialState);
intentAppsReducer.with(intentAppsStateReceived, (state, { payload: [library] }) => ({
  ...state,
  library,
  loaded: true,
}));
intentAppsReducer.with(intentAppsActionStarted, (state, { payload: [kind, appId] }) => ({
  ...state,
  busy: { kind, appId },
  failure: state.failure?.kind === kind ? null : state.failure,
}));
intentAppsReducer.with(intentAppsActionFinished, (state) => ({ ...state, busy: null }));
intentAppsReducer.with(intentAppsActionFailed, (state, { payload: [kind, appId, error] }) => ({
  ...state,
  busy: null,
  failure: { kind, appId, error },
}));
intentAppsReducer.with(intentAppPackageChecked, (state, { payload: [packageInstall] }) => ({
  ...state,
  packageInstall,
}));
intentAppsReducer.with(intentAppPackageInstalled, (state, { payload: [uploadId] }) =>
  state.packageInstall?.uploadId === uploadId
    ? { ...state, packageInstall: { ...state.packageInstall, installed: true } }
    : state,
);
intentAppsReducer.with(intentAppPackageDismissed, (state) => ({
  ...state,
  packageInstall: null,
  failure:
    state.failure?.kind === 'install' || state.failure?.kind === 'approve' ? null : state.failure,
}));
intentAppsReducer.with(intentAppIconReceived, (state, { payload: [key, url] }) => ({
  ...state,
  icons: { ...state.icons, [key]: url },
}));
intentAppsReducer.with(intentAppFolderPicked, (state, { payload: [folderPick] }) => ({
  ...state,
  folderPick,
}));
intentAppsReducer.with(intentAppAuditRequested, (state, { payload: [appId, cursor] }) => ({
  ...state,
  audit:
    cursor && state.audit?.appId === appId
      ? { ...state.audit, loading: true, error: null }
      : { appId, entries: [], nextCursor: null, loading: true, error: null },
}));
intentAppsReducer.with(intentAppAuditReceived, (state, { payload: [appId, page, append] }) =>
  state.audit?.appId === appId
    ? {
        ...state,
        audit: {
          appId,
          entries: append ? [...state.audit.entries, ...page.entries] : page.entries,
          nextCursor: page.nextCursor,
          loading: false,
          error: null,
        },
      }
    : state,
);
intentAppsReducer.with(intentAppAuditFailed, (state, { payload: [appId, error] }) =>
  state.audit?.appId === appId
    ? { ...state, audit: { ...state.audit, loading: false, error } }
    : state,
);
intentAppsReducer.with(intentAppAuditClosed, (state) => ({ ...state, audit: null }));
intentAppsReducer.with(intentAppRiskPreviewRequested, (state, { payload: [key] }) => ({
  ...state,
  riskPreview: { key, pending: true, flags: [] },
}));
intentAppsReducer.with(intentAppRiskPreviewReceived, (state, { payload: [key, flags] }) =>
  state.riskPreview?.key === key
    ? { ...state, riskPreview: { key, pending: false, flags } }
    : state,
);
intentAppsReducer.with(intentAppLauncherRequested, (state) => ({
  ...state,
  launcherRequests: state.launcherRequests + 1,
}));
