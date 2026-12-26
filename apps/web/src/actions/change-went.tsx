import { Alert, AlertDescription, useText } from 'vaults-ui';

import {
  CHANGE_STOP,
  NOT_FINISHED,
  SUPER_ADMINS_STATE,
  type SuperAdminsWent
} from '../adapters/change-super-admins.js';

type Words = ReturnType<typeof useText>;

const SAYS: Readonly<Record<SuperAdminsWent, (t: Words) => string>> = {
  [SUPER_ADMINS_STATE.changed]: (t) => t('committeeChange.went.changed'),
  [SUPER_ADMINS_STATE.othersHold]: (t) => t('committeeChange.went.others-hold'),
  [SUPER_ADMINS_STATE.left]: (t) => t('committeeChange.went.left'),
  [CHANGE_STOP.notThisChange]: (t) => t('committeeChange.went.not-this-change'),
  [CHANGE_STOP.unread]: (t) => t('committeeChange.went.unread'),
  [CHANGE_STOP.joinsMissing]: (t) => t('committeeChange.went.joins-missing'),
  [CHANGE_STOP.notEnough]: (t) => t('committeeChange.went.not-enough'),
  [CHANGE_STOP.notSent]: (t) => t('committeeChange.went.not-sent'),
  [CHANGE_STOP.mayBeSent]: (t) => t('committeeChange.went.may-be-sent'),
  [CHANGE_STOP.changedElsewhere]: (t) => t('committeeChange.went.changed-elsewhere'),
  [NOT_FINISHED]: (t) => t('committeeChange.went.not-finished')
};

/** Where sending the change got to: plain words only once every contract changed, and otherwise a notice of what is left. */
export function ChangeWent({ went }: { went: SuperAdminsWent }) {
  const t = useText();
  const says = SAYS[went](t);
  if (went === SUPER_ADMINS_STATE.changed)
    return (
      <p className="text-sm" data-went={went}>
        {says}
      </p>
    );
  return (
    <Alert data-went={went}>
      <AlertDescription>{says}</AlertDescription>
    </Alert>
  );
}
