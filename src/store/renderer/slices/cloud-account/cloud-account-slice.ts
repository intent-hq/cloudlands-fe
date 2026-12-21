/**
 * Intent account (cloud sign-in), Settings → Labs → Intent account (default off).
 *
 * A read-through view of the session main owns
 * (`docs/protocol/cloud-accounts.md` §8). Main's replies and
 * `cloud-account:changed` pushes are the only thing that changes `account`;
 * the renderer sends sign-in, cancel and sign-out requests.
 */

import { createAction } from '@themislib/themis/utils/store/create-action';
import { createReducer } from '@themislib/themis/utils/store/create-reducer';
import type {
  CloudAccountProvider,
  CloudAccountSnapshot,
  CloudAccountState,
} from '$shared/types/cloud-account';

export interface CloudAccountSliceState {
  /** Main's Labs switch; off hides every account surface. */
  labEnabled: boolean;
  account: CloudAccountState;
  /** A sign-out request is in flight. */
  signingOut: boolean;
}

export const initialState: CloudAccountSliceState = {
  labEnabled: false,
  account: { status: 'signed-out', problem: null },
  signingOut: false,
};

/** Main → saga → reducer: the Labs switch and the session's current state. */
export const cloudAccountStateReceived = createAction<[snapshot: CloudAccountSnapshot]>(
  'cloudAccount/stateReceived',
);
/** Settings → Labs → Intent account. */
export const cloudAccountLabRequested = createAction<[enabled: boolean]>(
  'cloudAccount/labRequested',
);
export const cloudAccountSignInRequested = createAction<[provider: CloudAccountProvider]>(
  'cloudAccount/signInRequested',
);
export const cloudAccountSignInCancelled = createAction('cloudAccount/signInCancelled');
export const cloudAccountSignOutRequested = createAction('cloudAccount/signOutRequested');
export const cloudAccountSignOutFinished = createAction('cloudAccount/signOutFinished');

export const cloudAccountReducer = createReducer<CloudAccountSliceState>(initialState);
cloudAccountReducer.with(cloudAccountStateReceived, (state, { payload: [snapshot] }) => ({
  ...state,
  labEnabled: snapshot.labEnabled,
  account: snapshot.account,
}));
cloudAccountReducer.with(cloudAccountSignOutRequested, (state) => ({
  ...state,
  signingOut: true,
}));
cloudAccountReducer.with(cloudAccountSignOutFinished, (state) => ({
  ...state,
  signingOut: false,
}));
