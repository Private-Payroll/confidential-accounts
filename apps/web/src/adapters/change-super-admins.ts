/** A change of who holds the company's contracts, sent by one action in a super admin's own wallet; this page reads back
 * only where it got to, and never says a change that may still land did not. */
import { changeSuperAdminsInTheWallet, type SuperAdminCompany } from 'vaults-web-shared/super-admin-ask.js';
import {
  CHANGE_STOP,
  type ChangeStop,
  SUPER_ADMINS_STATE,
  type SuperAdminsState
} from 'vaults-web-shared/super-admin-change-stops.js';

import { ACCOUNT_ORIGIN } from './session.js';

export { CHANGE_STOP, SUPER_ADMINS_STATE };

/** The change was not known to finish: the window closed, or it stopped for a reason it did not name. */
export const NOT_FINISHED = 'not-finished';

/** Where the change got to: a way it ended, a named stop, or not known to have finished. */
export type SuperAdminsWent = SuperAdminsState | ChangeStop | typeof NOT_FINISHED;

const NAMED: readonly SuperAdminsWent[] = [...Object.values(SUPER_ADMINS_STATE), ...Object.values(CHANGE_STOP)];

/**
 * Has the person's wallet send what is left of the change named, or with none bring the company's vaults to the
 * committee holding its account. Never throws: a window closed part way may have sent some of it.
 */
export async function changeSent(
  company: SuperAdminCompany,
  asked: { readonly change?: string; readonly asSuperAdmin: boolean }
): Promise<SuperAdminsWent> {
  try {
    const ended = await changeSuperAdminsInTheWallet(company, ACCOUNT_ORIGIN, asked);
    const { state }: { readonly state?: unknown } = ended.outcome ?? {};
    const said = ended.of === 'done' ? state : ended.code;
    const named = NAMED.find((w) => w === said);
    if (named !== undefined) return named;
    return ended.of === 'stopped' && ended.unconfirmed > 0 ? CHANGE_STOP.mayBeSent : NOT_FINISHED;
  } catch (e) {
    /* How the window ended says nothing of what it sent first: the chain does, read again on the next press. */
    console.warn(e);
    return NOT_FINISHED;
  }
}
