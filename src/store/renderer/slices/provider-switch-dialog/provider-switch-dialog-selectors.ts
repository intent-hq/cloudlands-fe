import { getItems } from '@themislib/themis/utils/collections/collection-utils';
import { store } from '../../store';
import type {
  ProviderSwitchDialogSliceState,
  ProviderSwitchDialogView,
} from './provider-switch-dialog-types';

const viewByState = new WeakMap<ProviderSwitchDialogSliceState, ProviderSwitchDialogView>();

/** The dialog view: rows in order, with each agent's run result merged in. */
export const selectProviderSwitchDialog = store.createSelector(
  (state): ProviderSwitchDialogView => {
    const slice = state.providerSwitchDialog;
    let cached = viewByState.get(slice);
    if (!cached) {
      const { rows, outcomes, workersSwitched, ...fields } = slice;
      cached = {
        ...fields,
        rows: getItems(rows).map((row) => {
          const switched = row.agents.reduce(
            (total, agent) => total + (workersSwitched[agent.agentId] ?? 0),
            0,
          );
          return {
            ...row,
            ...(switched > 0 ? { workersSwitched: switched } : {}),
            agents: row.agents.map((agent) =>
              outcomes[agent.agentId] ? { ...agent, outcome: outcomes[agent.agentId] } : agent,
            ),
          };
        }),
      };
      viewByState.set(slice, cached);
    }
    return cached;
  },
);
