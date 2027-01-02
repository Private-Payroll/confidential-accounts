/**
 * Seals the newest pay key to the seats owed it, in the upkeep and right after a change of the key. The key comes from
 * this seat's own copy on the chain, or from the key changes it holds.
 */
import type { Hex } from 'vaults-core/core/crypto.js';
import { messageOf } from 'vaults-core/core/what-was-thrown.js';
import { governedCallServiceThrough } from 'vaults-web-shared/governed-call-through-the-view.js';
import { type ChainCall, NotHandedOver } from 'vaults-web-shared/hand-over.js';
import { type PayKeyWrap, payKeyWrappedHere } from 'vaults-web-shared/pay-key-wrapped-here.js';
import { signerMaterialOf } from 'vaults-web-shared/private-state.js';

import type { CompanyReach } from './company-reach.js';
import type { StepContext } from './definition.js';
import { ActionStopped } from './run.js';
import type { watchedSteps } from './upkeep-watched.js';

/* Each seal is sent from the person's own wallet. A service may pay its fee, but is never handed the seal to send. */
/** The person's own wallet's send of a call to the chain. @throws NotHandedOver when this wallet reaches none. */
export const sentFromTheOwnWallet = (r: Pick<CompanyReach, 'handOver'>) => {
  const over = r.handOver;
  const send = over.toChain;
  if (over.refused !== undefined || send === undefined)
    throw new NotHandedOver(over.refused ?? 'this wallet reaches no way to send the call itself. Nothing was sent.');
  return send;
};

const sealedFromTheOwnWallet = (ctx: Pick<StepContext, 'doing'>, r: CompanyReach) => async (wrap: PayKeyWrap) => {
  if (wrap.recipient.toLowerCase() !== r.leaf.toLowerCase()) ctx.doing?.('encrypting-pay-key');
  const send = sentFromTheOwnWallet(r);
  const chain = await governedCallServiceThrough(r.stepView).callState(r.accountId);
  const tx = await r.builder.sealToSeat({ account: r.account, material: signerMaterialOf(r.seat), wrap, chain });
  const call: ChainCall = { kind: 'account-call', contract: r.account, circuit: 'sealToSeat' };
  await send(tx, call);
};

/** Why a seat has no copy on the chain, when no seal to it failed here. */
const NO_COPY_YET =
  'no copy of it is on the chain yet; a signer holding a copy seals it to their own seat at their next seat action';

/**
 * What the sealing may also use: keys held from earlier key changes, the seats that seal to themselves, and whether
 * every seat must hold a copy before the step is done. The seat that carries a change out asks for that, right after.
 */
export interface PayKeySealing {
  readonly held?: () => Promise<readonly Hex[]>;
  readonly selfSealing?: () => Promise<ReadonlyMap<string, string>>;
  readonly everySeat?: boolean;
}

/**
 * Seals the newest pay key this seat holds to itself and each seat with no copy of its own; a seal not made, no key held,
 * or with `everySeat` any seat still without a copy, leaves the upkeep partial and is named. True once every seat has one.
 */
export async function payKeySealedHere(
  ctx: StepContext,
  r: CompanyReach,
  w: ReturnType<typeof watchedSteps>,
  left: () => void,
  o: PayKeySealing = {}
): Promise<boolean> {
  let all = false;
  try {
    const { pureCircuits } = await import('vaults-contracts/account');
    const done = await payKeyWrappedHere({
      account: r.account.toLowerCase() as Hex,
      leaf: r.leaf.toLowerCase() as Hex,
      wraps: async () =>
        r.builder.payKeyWraps((await governedCallServiceThrough(r.stepView).callState(r.accountId)).accountState),
      open: r.ownPayKey,
      commitmentOf: (key) => pureCircuits.payKeyCommitmentOf(key),
      sealed: sealedFromTheOwnWallet(ctx, r),
      stops: (e) => e instanceof ActionStopped,
      ...(o.held === undefined ? {} : { held: o.held }),
      ...(o.selfSealing === undefined ? {} : { selfSealing: o.selfSealing })
    });
    all = done !== 'not-held' && done.unwrapped.length === 0;
    const named = done === 'not-held' ? [] : o.everySeat === true ? done.unwrapped : done.notSealed.map((x) => x.leaf);
    if (done === 'not-held' || named.length > 0) left();
    if (done === 'not-held') ctx.show({ key: 'act.upkeep.left.pay-key-not-held' });
    else if (named.length > 0) {
      const why = new Map(done.notSealed.map((x) => [x.leaf, messageOf(x.why)] as const));
      const seats = named.map((leaf) => `${leaf}: ${why.get(leaf) ?? NO_COPY_YET}`).join('; ');
      ctx.show({ key: 'act.upkeep.left.pay-key-not-sealed', values: { seats } });
    }
  } catch (e) {
    if (e instanceof ActionStopped) throw e;
    left();
  }
  w.rethrow();
  return all;
}
