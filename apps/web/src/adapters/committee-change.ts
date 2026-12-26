import {
  COMMITTEE_CHANGE_REFUSAL,
  committeeChangeRefusal,
  type CommitteeChangeView,
  type CommitteeTarget,
  signCommitteeChangeOnDevice
} from 'vaults-web-shared/committee-change-on-device.js';
import { canOpenCompanies, companyKeysForVaults, openKeysWithWallet } from 'vaults-web-shared/keyring.js';
import { signCommitteeChangeFromTheWallet } from 'vaults-web-shared/wallet-asks.js';

import { changeSent, type SuperAdminsWent } from './change-super-admins.js';
import { namedIn, type PageView } from './filing-judge.js';
import { keyringFor } from './keyring-person.js';
import { ACT_REFUSAL, ACTED, type ActRefusal, refusalOf } from './refusals.js';
import { ACCOUNT_ORIGIN } from './session.js';

/* A super admin signs the change that brings the company's vaults to the committee holding its account, and once enough
 * have signed for a vault their own wallet sends it. No roster, seat, signer key or vault-key offer is read for it. */

/** What a press came to: refused, or done with `went` saying where sending got to, null while more must sign. */
export type Acted =
  { of: typeof ACTED.done; went: SuperAdminsWent | null } | { of: typeof ACTED.refused; why: ActRefusal };

type Key = { tag: string; value: string };

/** Where a change's signatures are written through the view; sent and never shown. */
const CHANGE = { to: 'committee-change' } as const;

/** Whether any contract has the signatures it needs, by our service's count: the wallet counts them itself on the chain. */
const enoughFor = (counts: readonly { readonly have: unknown; readonly required: unknown }[]): boolean =>
  counts.some((c) => typeof c.have === 'number' && typeof c.required === 'number' && c.have >= c.required);

const refused = (why: ActRefusal): Acted => ({ of: ACTED.refused, why });

/** WHY NOTHING IS DONE FOR THIS PERSON FROM THIS PAGE, or null when they are signed in on a page set up with an
 * account to sign with. Nothing of any company is read. */
async function signedInHere(personId: string): Promise<ActRefusal | null> {
  if (ACCOUNT_ORIGIN === '') return ACT_REFUSAL.notSetUp;
  if (!(await keyringFor(personId))) return ACT_REFUSAL.notSignedIn;
  return null;
}

/** The committee key this person's account gives for the company. */
const committeeKeyFor = async (companyId: string): Promise<Key> =>
  (await companyKeysForVaults(companyId, ACCOUNT_ORIGIN)).committeeKey;

/** Signs the change that brings the company's contracts to the committee holding its account, on every contract whose
 * committee holds this person's wallet key; that key is their whole standing, and no seat or roster is read. */
export async function signChange(personId: string, opening: PageView): Promise<Acted> {
  const companyId = opening.company;
  try {
    const notHere = await signedInHere(personId);
    if (notHere !== null) return refused(notHere);
    /* The page's saved keys are opened so this person's wallet can be asked for its key for the company. */
    if (!canOpenCompanies()) await openKeysWithWallet(ACCOUNT_ORIGIN);
    /* The change as the service keeps it, read through the opening's view: read once, and again after each write that can move it. */
    const view = async () =>
      // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- the one place this route's answer is read as its type
      (await opening.committeeChange()) as CommitteeChangeView;
    /* The shared step's own check, asked first so a refusal comes back as one; "nothing to sign" is told by its code. */
    const released = await companyKeysForVaults(companyId, ACCOUNT_ORIGIN);
    /* The only committee a change may install: the one holding the account on the chain, read afresh by this person's own
     * wallet at each ask, which also checks nothing it read has moved. */
    const targetNow = async (): Promise<CommitteeTarget> => {
      const holders = await opening.stillAsRead();
      return {
        account: {
          committee: holders.committee.map((k) => ({ tag: k.tag, value: k.value })),
          threshold: holders.threshold
        },
        inProgress: null
      };
    };
    const [now, mine, target] = [await view(), released.committeeKey, await targetNow()];
    /* Named before anything is kept: what a write or the wallet makes stale is not read again for it. */
    const named = await namedIn(opening);
    const send = async (): Promise<Acted> => {
      if (named === null) return refused(ACT_REFUSAL.didNotFinish);
      const company = { accountId: named.record, label: named.company, account: named.account };
      return { of: ACTED.done, went: await changeSent(company, { asSuperAdmin: false }) };
    };
    const check = committeeChangeRefusal(now, mine, target);
    /* Signed enough already, by a press that stopped before it was sent: what is left is only to send. */
    if (
      check?.code === COMMITTEE_CHANGE_REFUSAL.nothingToSign &&
      enoughFor(now.contracts.map((c) => ({ have: c.signedIndexes.length, required: c.required })))
    )
      return await send();
    if (check !== null) {
      return refused(
        check.code === COMMITTEE_CHANGE_REFUSAL.nothingToSign
          ? ACT_REFUSAL.nothingToSign
          : ACT_REFUSAL.committeeDisagrees
      );
    }
    const kept = await signCommitteeChangeOnDevice({
      view,
      walletKey: () => committeeKeyFor(companyId),
      target: targetNow,
      askWallet: (ask) => signCommitteeChangeFromTheWallet(ACCOUNT_ORIGIN, ask),
      send: async (body) =>
        // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- the one place this write's answer is read as its type
        (await opening.write([{ to: CHANGE.to, body }]))[0] as { results: readonly Record<string, unknown>[] }
    });
    const ready = enoughFor(
      kept.results.filter((r) => r['state'] === 'kept').map(({ have, required }) => ({ have, required }))
    );
    return ready ? await send() : { of: ACTED.done, went: null };
  } catch (e) {
    return refused(refusalOf(e));
  }
}
