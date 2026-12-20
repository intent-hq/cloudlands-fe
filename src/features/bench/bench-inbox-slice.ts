import { createAction } from '@themislib/themis/utils/store/create-action';
import { createReducer } from '@themislib/themis/utils/store/create-reducer';

export type InboxTriage = Record<string, number>;
export const setBenchInboxTriage =
  createAction<[scope: string, records: InboxTriage]>('benchInbox/setTriage');
export const benchInboxReducer = createReducer<{ scope: string | null; records: InboxTriage }>({
  scope: null,
  records: {},
});
benchInboxReducer.with(setBenchInboxTriage, (_state, { payload: [scope, records] }) => ({
  scope,
  records,
}));
