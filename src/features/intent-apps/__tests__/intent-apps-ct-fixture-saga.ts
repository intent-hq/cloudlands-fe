/**
 * The component tests' stand-in for the intent-apps saga: it records every
 * action, answers a folder pick with `pickedFolder` and an approval dry run
 * with `daemonFlags`. Not used by production code.
 */
import { put, takeEvery } from 'typed-redux-saga';
import type { IntentAppRiskFlag } from '$shared/intent-apps/intent-apps-types';
import {
  intentAppFolderPicked,
  intentAppRiskPreviewReceived,
} from '$store/renderer/slices/intent-apps/intent-apps-slice';

export function intentAppsCtFixtureSaga(options: {
  recorded: Array<{ type: string; payload: unknown }>;
  pickedFolder: string;
  daemonFlags: IntentAppRiskFlag[];
}) {
  return function* intentAppsFixtureSaga() {
    yield* takeEvery('*', function* record(action: { type: string; payload?: unknown }) {
      options.recorded.push({ type: action.type, payload: action.payload });
      if (action.type === 'intentApps/folderPickRequested') {
        const [requestId, access] = action.payload as [number, 'read' | 'write'];
        yield* put(intentAppFolderPicked({ requestId, access, path: options.pickedFolder }));
      }
      if (action.type === 'intentApps/riskPreviewRequested') {
        const [key] = action.payload as [string];
        yield* put(intentAppRiskPreviewReceived(key, options.daemonFlags));
      }
    });
  };
}
