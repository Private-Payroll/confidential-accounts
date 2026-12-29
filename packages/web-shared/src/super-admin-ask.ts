/** What a super admin's page asks of the person's wallet, and the signed request it carries to the service. They need hold
 * no seat, so the company is named by its label and account, and the wallet checks both on the chain. */
import type { AccountAddress, CompanyLabel } from 'midnight-identity/profile/company-label';
import { US_TO_A_WALLET } from 'vaults-core/core/wallet-sign-in-ask.js';
import { SUPER_ADMIN_HEADER, superAdminHeaderFor } from 'vaults-core/midnight/super-admin-request.js';

import { walletCallsOnPage } from './asks-on-page.js';
import { readsAreStale, STALE } from './company-reads-stale.js';
import { currentUser, isSignedIn, savedKeysForTheWallet } from './keyring.js';
import type { SuperAdminDoors } from './super-admin-change.js';
import { actInTheWallet, type ActOutcome } from './wallet-act.js';
import { showWaitingFor } from './wallet-asks.js';
import {
  askWalletToSignSuperAdminUpdates,
  askWalletToSignTheChange,
  askWalletToSignTheRequest
} from './wallet-committee.js';
import { walletInThisPage } from './wallet-frame.js';
import { type Openable, openWalletDialog, type WalletDialog } from './wallet-sign-in.js';

type Key = { readonly tag: string; readonly value: string };

/** A company as a super admin's page names it: the service's record, the label its keys are drawn for, and its account. */
export interface SuperAdminCompany {
  readonly accountId: string;
  readonly label: CompanyLabel;
  readonly account: AccountAddress;
}

/** Opens the wallet for one ask, shows the page waiting on it, and closes it when the ask fails. */
async function inTheWallet<T>(
  walletOrigin: string,
  view: Openable,
  ask: (dialog: WalletDialog) => Promise<T>
): Promise<T> {
  if (!isSignedIn()) throw new Error('not signed in');
  const dialog = openWalletDialog(view, walletOrigin);
  const done = showWaitingFor(dialog);
  try {
    return await ask(dialog);
  } catch (e) {
    dialog.giveUp();
    throw e;
  } finally {
    done();
  }
}

/** The signed request, per company and person, for this visit only: one press in the wallet serves every call after it. */
const signed = new Map<string, { readonly key: Key; readonly header: string }>();

/** The person's key for the company and the header that carries their signed request, asked of the wallet once per company
 * and person on a visit; the key is the one the wallet signed with, never one the service gave. */
export async function superAdminSigned(
  company: SuperAdminCompany,
  walletOrigin: string,
  view: Openable = walletInThisPage(window),
  atOrigin: string = window.location.origin
): Promise<{ readonly key: Key; readonly headers: Record<string, string> }> {
  const user = currentUser()?.id;
  if (user === undefined) throw new Error('not signed in');
  const at = `${company.accountId} ${user}`;
  let held = signed.get(at);
  if (held === undefined) {
    const answer = await inTheWallet(walletOrigin, view, (dialog) =>
      askWalletToSignTheRequest(
        view,
        walletOrigin,
        {
          company: company.label,
          account: company.account,
          record: company.accountId,
          user,
          atOrigin,
          name: US_TO_A_WALLET.name,
          rdns: US_TO_A_WALLET.rdns
        },
        dialog
      )
    );
    held = { key: answer.signer, header: superAdminHeaderFor({ key: answer.signer, signature: answer.signature }) };
    signed.set(at, held);
  }
  return { key: held.key, headers: { [SUPER_ADMIN_HEADER]: held.header } };
}

/**
 * Sends what is left of a change of who holds the company's contracts from this person's wallet, or with no `change`
 * brings its vaults to the committee holding its account. Their saved keys are never handed over: it needs none.
 * @param change The change's identity, where the super admins raised one.
 * @param asSuperAdmin True where the person may hold no seat, so each call carries their signed request.
 */
export async function changeSuperAdminsInTheWallet(
  company: SuperAdminCompany,
  walletOrigin: string,
  asked: { readonly change?: string; readonly asSuperAdmin: boolean },
  view: Openable = walletInThisPage(window)
): Promise<ActOutcome> {
  const person = currentUser()?.id;
  if (person === undefined) throw new Error('not signed in');
  /* Handed in sealed, for the account this wallet may keep for the company; the action changes nothing in them. */
  const keyring = await savedKeysForTheWallet();
  const headers = asked.asSuperAdmin ? (await superAdminSigned(company, walletOrigin, view)).headers : undefined;
  const send = walletCallsOnPage(() => currentUser()?.id ?? null, headers);
  try {
    return await inTheWallet(walletOrigin, view, (dialog) =>
      actInTheWallet(
        view,
        walletOrigin,
        {
          intent: {
            name: 'change-super-admins',
            record: company.accountId,
            company: company.label,
            account: company.account,
            ...(asked.change === undefined ? {} : { change: asked.change })
          },
          call: async (request) => {
            if (currentUser()?.id !== person)
              throw new Error('the person signed in changed, so nothing more is sent for this action.');
            return send(request);
          },
          savedKeys: { person, keyring, keep: async () => null },
          minutes: 30,
          name: US_TO_A_WALLET.name,
          rdns: US_TO_A_WALLET.rdns
        },
        dialog
      )
    );
  } finally {
    /* Whatever was sent, what this page read of the company came before it. */
    readsAreStale({ company: company.accountId, why: STALE.actedInTheWallet, signedIn: true });
  }
}

/** The wallet as a super admin's doors reach it: its key for the company, its update signatures and its own signature on a change. */
export function superAdminWallet(
  company: SuperAdminCompany,
  walletOrigin: string,
  view: Openable = walletInThisPage(window),
  atOrigin: string = window.location.origin
): SuperAdminDoors['wallet'] {
  const asking = { atOrigin, name: US_TO_A_WALLET.name, rdns: US_TO_A_WALLET.rdns };
  return {
    key: async () => (await superAdminSigned(company, walletOrigin, view, atOrigin)).key,
    signUpdates: async (ask) =>
      inTheWallet(walletOrigin, view, async (dialog) => {
        const read = await askWalletToSignSuperAdminUpdates(view, walletOrigin, { ...asking, ...ask }, dialog);
        return { signer: read.signer, signatures: read.signatures };
      }),
    signJoin: async (ask) =>
      inTheWallet(walletOrigin, view, (dialog) =>
        askWalletToSignTheChange(view, walletOrigin, { ...asking, ...ask }, dialog)
      )
  };
}
