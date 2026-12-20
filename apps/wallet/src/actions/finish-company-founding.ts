/** What a run of finishing a company stands on, read from the saved keys and checked against this wallet's words. */
import { type CompanyLabel, readCompanyLabel } from 'midnight-identity/profile/company-label';

import { type SavedCreation, withCreation } from '../../../../packages/web-shared/src/keyring-blob.js';
import type { AccountStartCommitments } from '../../../../src/core/company-founding.js';
import { type Hex, HEX64, unwrapKey } from '../../../../src/core/crypto.js';
import { foundingStateRefusal, openStateRecord } from '../../../../src/core/founding-state.js';
import type { StateBlinding } from '../../../../src/core/types.js';
import { type FoundingSeat, foundingSeatOf } from '../keyring/founding-seat.js';
import { pinnedFor } from './company-pin.js';
import { type StepContext, StepRefused, type Words } from './definition.js';

/** The words of a finishing step's refusal. */
export const why = (key: string, values?: Readonly<Record<string, string | number>>): Words => ({
  key: `act.finish-company.why.${key}`,
  ...(values === undefined ? {} : { values })
});
/** Refuses the step with the words for `key`. */
export const refuse = (key: string): never => {
  throw new StepRefused(why(key));
};

/** What one run of the action has found, checked once, and kept up to date as it keeps the saved keys. */
export interface Found {
  readonly label: CompanyLabel;
  readonly seat: FoundingSeat;
  readonly payRecordKey: Hex;
  /** What the account's constructor takes from the company's first state. */
  readonly start: AccountStartCommitments;
  creation: SavedCreation;
}

/** What every step stands on, worked out from the saved keys and this wallet's words. @throws StepRefused where they disagree. */
export async function foundingRead(ctx: StepContext, asked: string): Promise<Found> {
  const label = readCompanyLabel(asked) ?? refuse('not-a-label');
  const wallet = ctx.held.wallet ?? refuse('no-record');
  if (ctx.keyring === null) return refuse('no-saved-keys');
  const kept = ctx.keyring.open().read();
  /* A creation set aside (Start again, when its deploy had not landed) is taken up again by finishing it: the page
   * offers Finish for one only once the service shows its deploy landed, and every step reads the chain itself. */
  const active = Object.values(kept.creations ?? {}).find((c) => c.label === label && c.setAside !== true);
  const aside =
    active === undefined
      ? Object.values(kept.creations ?? {}).find((c) => c.label === label && c.setAside === true)
      : undefined;
  let creation: SavedCreation =
    active ??
    (aside === undefined
      ? refuse('no-creation')
      : (() => {
          const { setAside: _taken, ...takenUp } = aside;
          return takenUp as SavedCreation;
        })());
  const pinned = pinnedFor(ctx, label);
  if (pinned.of === 'pinned' ? pinned.from !== 'created' : !wallet.drewTheLabel(label)) refuse('not-drawn-here');
  /* A pin with no deploy kept beside it, or a deploy for another account, is the saved keys disagreeing with
   * themselves: nothing is built over it. */
  if (pinned.of === 'pinned' && (creation.deploy === null || creation.deploy.account.toLowerCase() !== pinned.account))
    refuse('pinned-without-deploy');
  const seat = await foundingSeatOf(ctx.held.identity, label);
  const founding = creation.request.founding;
  if (String(creation.foundingKey.value).toLowerCase() !== seat.walletKey.value) refuse('not-your-key');
  if (
    founding.seat.signingPublicKey.toLowerCase() !== seat.signingPublicKey ||
    founding.seat.wrappingPublicKey.toLowerCase() !== seat.wrappingPublicKey ||
    founding.seat.leaf.toLowerCase() !== seat.leaf
  )
    refuse('not-your-seat');
  if (foundingStateRefusal(founding.state, creation.accountId, seat.signingPublicKey) !== null)
    refuse('state-not-signed');
  const wrapped =
    founding.account.wrappedKeys.find((w) => w.signerId === founding.seat.signerId) ?? refuse('state-not-signed');
  let payRecordKey: string;
  let blinding: StateBlinding;
  try {
    blinding = openStateRecord(founding.state, unwrapKey(wrapped, seat.wrappingSecret) as Hex).blinding;
    payRecordKey = String(blinding.payRecordKey ?? '');
  } catch {
    return refuse('state-not-signed');
  }
  if (!HEX64.test(payRecordKey)) refuse('no-pay-record-key');
  if (!HEX64.test(String(blinding.assetBlinding))) refuse('no-asset-blinding');
  const { accountStartOf } = await import('../../../../src/midnight/commitments.js');
  const start = accountStartOf(blinding);
  if (aside !== undefined) {
    const takenUp = creation;
    await ctx.keyring.keep((k) => withCreation(k, takenUp));
    creation = takenUp;
  }
  return {
    label,
    seat,
    payRecordKey: payRecordKey as Hex,
    start,
    creation
  };
}
