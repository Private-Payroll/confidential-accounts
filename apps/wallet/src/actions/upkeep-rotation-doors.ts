/** What changing the company's key and sealing its pay key read from this wallet alone, for a seat action's upkeep. */
import { directoryChangeFiledHere } from '../../../../packages/web-shared/src/anchored-on-the-way-in.js';
import {
  anchoredRotationsIn,
  companyKeyHere,
  type RotationDoors,
  type SealedAnswer
} from '../../../../packages/web-shared/src/company-key-here.js';
import { governedCallServiceThrough } from '../../../../packages/web-shared/src/governed-call-through-the-view.js';
import { grantsReadWith, revokedAtHere } from '../../../../packages/web-shared/src/purpose-wraps.js';
import { seatsLeavingHere } from '../../../../packages/web-shared/src/seats-leaving-here.js';
import { type Hex, signingPublicKeyOf } from '../../../../src/core/crypto.js';
import { peopleServed } from '../../../../src/core/person-record.js';
import type { SealedAccount } from '../../../../src/core/types.js';
import { payKeyCircuitsHere } from '../../../../src/midnight/pay-key-commitment.js';
import { type CompanyReach, rosterOrNone } from './company-reach.js';
import { payKeysOnTheChainFor } from './payments-on-the-chain.js';
import { anchorDoorsIn } from './upkeep-anchor-doors.js';

const isSealedAccount = (v: unknown): v is SealedAccount => typeof v === 'object' && v !== null;

const sealedAccountOf = async (view: { readonly account: () => Promise<unknown> }): Promise<SealedAccount> => {
  const answer = await view.account();
  if (!isSealedAccount(answer)) throw new TypeError('the company account did not read as an account');
  return answer;
};

const isInbox = (b: unknown): b is { readonly inbox?: SealedAnswer | null } => typeof b === 'object' && b !== null;

/**
 * What sealing the pay key reads from the company's directory, each only when needed: the pay keys this seat holds from
 * changes of the key, and the seats with a copy in the newest anchored change, which each seal it to themselves.
 */
export const payKeySealingIn = (r: CompanyReach, everySeat: boolean, key?: Hex) => ({
  held: async (): Promise<readonly Hex[]> =>
    key !== undefined ? [key] : [...(await companyKeyHere(await rotationDoorsIn(r))).payKeys.values()],
  selfSealing: async (): Promise<ReadonlyMap<string, string>> => {
    const doors = await rotationDoorsIn(r);
    const here = await doors.records.directory();
    const rotated = (here.dir.rotations ?? []).length === 0 ? [] : anchoredRotationsIn(here, await doors.filings());
    return new Map(rotated.at(-1)?.change.wraps.map((x) => [x.seat, x.sealed]) ?? []);
  },
  everySeat
});

/**
 * What changing the company's key needs from this wallet alone: the directory and rounds as it reads them, the key it
 * was given, and the answers waiting to be carried across.
 */
export async function rotationDoorsIn(r: CompanyReach): Promise<RotationDoors> {
  const found = await r.judges.keysFoundFor(r.accountId, r.sealed);
  const records = {
    directory: r.judges.directoryHereFor(r.accountId, r.label, r.account, found, rosterOrNone(r.roster)),
    roundsOnChain: async (chainIds: readonly string[]) =>
      r.builder.roundsOnChain({
        account: r.account,
        indexer: r.chain.indexer,
        chainIds,
        seat: r.seat.signingSecret
      })
  };
  const anchor = await anchorDoorsIn(r);
  return {
    accountId: r.accountId,
    material: { signingSecret: r.seat.signingSecret },
    records,
    filings: () => r.stepView.current().filings(),
    served: async () => r.served(),
    chainPayKeys: payKeysOnTheChainFor(r),
    payKeyOpened: async (copy) => r.ownPayKey(copy.sealed),
    payKeyCircuits: payKeyCircuitsHere,
    account: r.account.toLowerCase() as Hex,
    onChain: async () =>
      r.builder.payKeyWraps((await governedCallServiceThrough(r.stepView).callState(r.accountId)).accountState),
    waiting: async () => {
      const view = r.stepView.current();
      const now = await sealedAccountOf(view);
      /* A person whose record does not read as one is passed over alone: what waits for them is not folded, and everybody else's is. */
      const handedOver = peopleServed(await view.list('people'), r.accountId)
        .people.filter((p) => p.handedOver)
        .map((p) => p.rec.id);
      const boxes: readonly unknown[] = handedOver.length === 0 ? [] : await view.handovers(handedOver);
      const handovers = boxes
        .filter(isInbox)
        .map((b) => b.inbox)
        .filter((b): b is SealedAnswer => b !== undefined && b !== null);
      return [...(now.pendingSigners ?? []).map((p) => p.sealed as SealedAnswer), ...handovers];
    },
    leaving: () =>
      seatsLeavingHere(
        {
          service: governedCallServiceThrough(r.stepView),
          accountId: r.accountId,
          records,
          leaves: r.judges.leavesFor(r.account)
        },
        found,
        true
      ),
    admitted: async () => r.judges.seatsAdmittedOn(await sealedAccountOf(r.stepView.current())),
    file: (change, signedFor) => directoryChangeFiledHere(anchor, change, signedFor),
    revoked: () =>
      revokedAtHere({
        accountId: r.accountId,
        versions: grantsReadWith((asked) => r.stepView.current().records(asked), r.accountId),
        directory: records.directory,
        signingPublicKey: signingPublicKeyOf(r.seat.signingSecret as Hex),
        released: async () => r.companyKey
      })
  };
}
