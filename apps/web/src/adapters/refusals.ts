import { CompanyStartedBySomebodyElse, FirstKeysNeedTheSignIn } from 'vaults-web-shared/company-creation.js';
import { SavedKeysDidNotOpen, SavedKeysWentBack } from 'vaults-web-shared/keyring.js';
import { ReadRanOutOfTime } from 'vaults-web-shared/read-bound.js';
import { AnotherPersonError, AuthError, ServiceRefused } from 'vaults-web-shared/service-transport.js';
import { WalletClosed } from 'vaults-web-shared/wallet-sign-in.js';

/* The codes themselves live in `refusal-codes.ts`, which loads nothing, so a screen the first download carries can name them without loading the keyring. */
import { ACT_REFUSAL, ACTED, type ActRefusal } from './refusal-codes.js';

export { ACT_REFUSAL, ACTED, type ActRefusal, SEAT_REFUSALS } from './refusal-codes.js';

/** An act the wallet was never asked, or whose answer could not be read: the one ending every act shares. */
export type ActRefused = { readonly of: typeof ACTED.refused; readonly why: ActRefusal };

export const refused = (why: ActRefusal): ActRefused => ({ of: ACTED.refused, why });

/** The refusal a failure from the keyring, the service, the account or the network is, told apart by its kind and never by its words (an ask that ran out while the account was open, by the refusal's `while`). */
export function refusalOf(e: unknown): ActRefusal {
  if (e instanceof AnotherPersonError || e instanceof CompanyStartedBySomebodyElse) return ACT_REFUSAL.anotherPerson;
  if (e instanceof AuthError) return ACT_REFUSAL.notSignedIn;
  if (e instanceof FirstKeysNeedTheSignIn) return ACT_REFUSAL.signInAgain;
  if (e instanceof SavedKeysDidNotOpen) return ACT_REFUSAL.keysDidNotOpen;
  if (e instanceof SavedKeysWentBack) return ACT_REFUSAL.keysWentBack;
  if (e instanceof ReadRanOutOfTime) return ACT_REFUSAL.readRanOut;
  /* By the kind's name, which the roster's refusal sets: the code that throws it is loaded only where a company is opened. */
  if (e instanceof Error && e.name === 'RosterNotBelieved') return ACT_REFUSAL.rosterNotBelieved;
  /* A company whose key the person's wallet has not released on this visit: a page load never asks, the person is offered the ask. */
  if (e instanceof Error && e.name === 'CompanyKeyNotOpened') return ACT_REFUSAL.notOpenedYet;
  /* The wallet was asked and holds no key this company's records need yet, as while a seat waits to be admitted. */
  if (e instanceof Error && e.name === 'RecordsNotReadYet') return ACT_REFUSAL.recordsNotReadYet;
  /* No answer at all, as the page's transport says it (`ServiceNotReached`, by its kind's name) or a fetch fails as the browser's does. */
  if ((e instanceof Error && e.name === 'ServiceNotReached') || e instanceof TypeError) return ACT_REFUSAL.unreachable;
  if (e instanceof ServiceRefused && e.code === 'fee-not-paid') return ACT_REFUSAL.feeNotPaid;
  if (e instanceof WalletClosed) {
    switch (e.refusal.of) {
      case 'declined':
        return ACT_REFUSAL.declined;
      case 'expired':
        return e.refusal.while === 'open' ? ACT_REFUSAL.ranOut : ACT_REFUSAL.expired;
      case 'unreadable':
      case 'not-allowed':
        return ACT_REFUSAL.unreadable;
      case 'no-wallet-tab':
        return ACT_REFUSAL.noWindow;
      case 'window-gone':
        return ACT_REFUSAL.windowGone;
      case 'busy':
        return ACT_REFUSAL.stillAtWork;
      case 'gave-up':
        return ACT_REFUSAL.gaveUp;
      case 'replaced':
        return ACT_REFUSAL.replaced;
      case 'silent':
        return ACT_REFUSAL.silent;
      default:
        return ACT_REFUSAL.didNotFinish;
    }
  }
  return ACT_REFUSAL.didNotFinish;
}
