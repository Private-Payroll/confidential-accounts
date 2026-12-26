/** The last step of a company's creation: the founding seat publishes its sealing key and seals the pay key to itself. */
import { base64 } from '@scure/base';
import { readAccountAddress } from 'midnight-identity/profile/company-label';
import type { CreationUpdate } from 'midnight-identity/profile/contract-keys';
import { fromHex, toHex } from 'vaults-core/core/crypto.js';
import { sealPayKeyTo } from 'vaults-core/midnight/on-chain-seal.js';
import { accountOfCreation, withoutCreation } from 'vaults-web-shared/keyring-blob.js';
import { signerMaterialOf } from 'vaults-web-shared/private-state.js';

import { FOUNDING_SEAT } from '../keyring/founding-seat.js';
import { sealingKeyOfSeat } from '../keyring/own-copy-opener.js';
import { pinHeldFor } from './company-pin.js';
import { refuse } from './finish-company-founding.js';
import { recordedWithUs, sentFromHere } from './finish-company-handed-over.js';
import { chainClock, type CreationRun, isBuilt, LOOK_AGAIN_MS } from './finish-company-run.js';
import { registryEntryOwed, registryWriteThrough, type SeatToEnter } from './registry-entry.js';

/** Where the founding seal stands, read by this wallet's own builder from the account the chain holds. */
const standingOf = async <K, I, U extends CreationUpdate>({ reach, f }: CreationRun<K, I, U>) => {
  const account = readAccountAddress(accountOfCreation(f.creation) ?? refuse('not-sent-yet')) ?? refuse('not-sent-yet');
  const seen = (await reach.chain.account(account)) ?? refuse('not-on-the-chain');
  const chain = { accountState: base64.encode(seen.state), parameters: base64.encode(seen.parameters) };
  const { standing } = await reach.build({
    ask: 'founding-seal-standing',
    accountState: chain.accountState,
    key: f.payRecordKey,
    leaf: f.seat.leaf
  });
  if (standing.committed !== null && !standing.isThisKey) refuse('other-pay-record-key');
  return { account, chain, standing };
};

/** The call that seals what the chain does not show yet: the seat's key, its copy of the pay key, or both. */
const sealBuilt = async <K, I, U extends CreationUpdate>(
  { reach, ctx, f }: CreationRun<K, I, U>,
  at: Awaited<ReturnType<typeof standingOf>>
): Promise<string> => {
  const sealingKey = sealingKeyOfSeat(ctx.held.identity, f.label, FOUNDING_SEAT);
  const sealed = sealPayKeyTo({
    account: at.account,
    seat: f.seat.leaf,
    key: f.payRecordKey,
    sealingKey: fromHex(sealingKey)
  });
  const built = await reach.build({
    ask: 'seal-to-seat',
    network: reach.network,
    account: at.account,
    material: signerMaterialOf(f.seat),
    chain: at.chain,
    ...(at.standing.published ? {} : { sealingKey }),
    ...(at.standing.wrapped ? {} : { wrap: { recipient: f.seat.leaf, sealed: toHex(sealed), payKey: f.payRecordKey } })
  });
  return built.tx;
};

/** Seals what is owed, waits until the chain shows it, and only then lets go of what was kept of the creation. */
export const foundingSealed = async <K, I, U extends CreationUpdate>(run: CreationRun<K, I, U>): Promise<void> => {
  const { reach, ctx, f } = run;
  const at = await standingOf(run);
  if (!at.standing.sealed) {
    const sealed = async () => (await standingOf(run)).standing.sealed;
    const tx = await sealBuilt(run, at);
    const call = { kind: 'account-call' as const, contract: at.account, circuit: 'sealToSeat' };
    await sentFromHere(run, tx, call, await chainClock(reach, at.account), sealed);
    while (!(await sealed())) await reach.pause(LOOK_AGAIN_MS, ctx.signal);
  }
  /* A creation our service never held stays kept, so the next opening hands it over again. */
  if (isBuilt(f.creation) && !f.creation.recorded)
    await recordedWithUs(run, f.creation, { onTheChain: true, carriedAgain: false });
  if (f.creation.recorded) await ctx.keyring!.keep((k) => withoutCreation(k, f.creation.accountId));
};

/**
 * The founding seat's entry in the private registry, owed once the account is finished and pinned to it: written by the
 * run after the action's steps, never holding up or changing how the action ends.
 */
export const entryOwed = <K, I, U extends CreationUpdate>(
  { reach, ctx, f }: CreationRun<K, I, U>,
  account: string
): void => {
  const kept = ctx.keyring?.open().read().accounts[f.creation.accountId];
  if (kept === undefined) return;
  const seat: SeatToEnter = {
    accountId: f.creation.accountId,
    label: f.label,
    account,
    n: kept.seat ?? FOUNDING_SEAT,
    scope: f.seat.scope,
    leaf: f.seat.leaf,
    ...(kept.registry === undefined ? {} : { mark: kept.registry })
  };
  const address = readAccountAddress(account);
  const held = address === null ? null : pinHeldFor(ctx, f.label, address);
  if (held === null || !registryEntryOwed(seat, { pinned: held.account, page: account }, [f.seat.leaf])) return;
  const parts = {
    accountId: f.creation.accountId,
    network: reach.network,
    build: reach.build,
    now: reach.now,
    ...(reach.ownWallet === undefined ? {} : { ownWallet: reach.ownWallet }),
    read: async (registry: string) => {
      const at = await reach.chain.account(registry);
      return at === null ? null : { registryState: base64.encode(at.state), parameters: base64.encode(at.parameters) };
    }
  };
  ctx.registryEntryOwed?.(async (c) => {
    await registryWriteThrough(c, parts, seat);
  });
};
