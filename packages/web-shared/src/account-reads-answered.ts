/** The vault worker's answers worked out by the company account's own functions, over a state the page handed in. */
import { fromBase64 } from 'vaults-core/core/base64-bytes.js';
import { fromHex, type Hex, HEX64, toHex } from 'vaults-core/core/crypto.js';
import { bytesOf } from 'vaults-core/core/crypto.js';
import { messageOf } from 'vaults-core/core/what-was-thrown.js';
import { payKeyWrapsIn } from 'vaults-core/midnight/pay-key-wraps.js';
import { sealingKeyOf } from 'vaults-core/midnight/vault-start.js';

import {
  anchorHeadsAfter,
  anchorTagIn,
  identityOfAChange,
  lastRecoveryIn,
  seatOpeningsIn,
  spendingPolicyKeysOf,
  vouchedRunIdentityOf
} from './governed-call-builder.js';
import { runChargeStandingOf } from './run-charge-builder.js';
import type { VaultBuilderDeps } from './vault-builder.js';
import type { SpendingPolicyKeysAsked, SpendingPolicyKeysMade, VaultAnswer, VaultAsk } from './vault-worker-client.js';
import type { WorkerDeps } from './vault-worker-deps.js';

/** One pair's keys by the account's own functions, or why they could not be made, so one pair's refusal is never another's. */
const keysMadeOf = (d: WorkerDeps, pair: SpendingPolicyKeysAsked): SpendingPolicyKeysMade => {
  try {
    return { keys: spendingPolicyKeysOf(d, pair) };
  } catch (e) {
    return { refused: messageOf(e) };
  }
};

/** Thirty-two bytes of a pay-key ask, or refused by name. */
const payKeyBytesOf = (name: string, value: string): Uint8Array => {
  if (!HEX64.test(value))
    throw new Error(`the ${name} asked about is not thirty-two bytes, so nothing was worked out.`);
  return fromHex(value as Hex);
};

/** The asks the account's own functions answer; any other ask is answered elsewhere, so this gives undefined. */
export const accountReadsAnswered = async (
  d: WorkerDeps,
  _withNetwork: VaultBuilderDeps,
  ask: VaultAsk
): Promise<VaultAnswer | undefined> => {
  switch (ask.ask) {
    case 'company-wide': {
      return { id: ask.id, ok: true, ask: 'company-wide', value: toHex(d.accountPure.companyWide()) };
    }
    case 'policy-bar-key': {
      const { policyBarKey } = d.accountPure;
      if (typeof policyBarKey !== 'function') {
        throw new Error(
          "this device was not given the account's function for the key its policy bar is kept under, so nothing was read."
        );
      }
      return { id: ask.id, ok: true, ask: 'policy-bar-key', value: toHex(policyBarKey()) };
    }
    case 'retired-seat-keys': {
      const { retiredSeatKeyOf } = d.accountPure;
      if (typeof retiredSeatKeyOf !== 'function') {
        throw new Error(
          "this device was not given the account's function for where it records a seat's retirement, so nothing was read."
        );
      }
      const keys = ask.seats.map((seat) => toHex(retiredSeatKeyOf(bytesOf('seat', seat))));
      return { id: ask.id, ok: true, ask: 'retired-seat-keys', keys };
    }
    case 'sealing-keys': {
      const account = d.accountLedger(d.runtimeState.deserialize(fromBase64(ask.accountState)).data);
      const keys = ask.seats.map((seat) => sealingKeyOf(account, seat));
      return { id: ask.id, ok: true, ask: 'sealing-keys', keys: keys.map((k) => (k === null ? null : toHex(k))) };
    }
    case 'pay-key-wraps': {
      const account = d.accountLedger(d.runtimeState.deserialize(fromBase64(ask.accountState)).data);
      return { id: ask.id, ok: true, ask: 'pay-key-wraps', wraps: payKeyWrapsIn(account) };
    }
    case 'pay-key-commitment': {
      const value = toHex(d.accountPure.payKeyCommitmentOf(payKeyBytesOf('pay key', ask.key)));
      return { id: ask.id, ok: true, ask: 'pay-key-commitment', value };
    }
    case 'pay-key-linked-from': {
      const earlier = d.accountPure.earlierSecretOf(payKeyBytesOf('link', ask.link), payKeyBytesOf('pay key', ask.key));
      return { id: ask.id, ok: true, ask: 'pay-key-linked-from', value: toHex(earlier) };
    }
    case 'spending-policy-keys':
      return { id: ask.id, ok: true, ask: 'spending-policy-keys', keys: ask.pairs.map((pair) => keysMadeOf(d, pair)) };
    case 'proposal-identity':
      return { id: ask.id, ok: true, ask: 'proposal-identity', identity: identityOfAChange(d, ask.change, ask.salt) };
    case 'vouched-run-identity':
      return { id: ask.id, ok: true, ask: 'vouched-run-identity', chainId: vouchedRunIdentityOf(d, ask.run) };
    case 'anchor-heads':
      return {
        id: ask.id,
        ok: true,
        ask: 'anchor-heads',
        ...anchorHeadsAfter(d, { after: ask.after, holders: ask.holders ?? [] })
      };
    case 'seat-openings':
      return {
        id: ask.id,
        ok: true,
        ask: 'seat-openings',
        ...seatOpeningsIn(d, {
          account: ask.account,
          openings: ask.openings,
          ...(ask.own === undefined ? {} : { own: ask.own })
        })
      };
    case 'anchor-tag':
      return { id: ask.id, ok: true, ask: 'anchor-tag', tag: anchorTagIn(d, ask.account, ask.material) };
    case 'last-recovery':
      return { id: ask.id, ok: true, ask: 'last-recovery', head: lastRecoveryIn(d, fromBase64(ask.accountState)) };
    case 'run-charged':
      return {
        id: ask.id,
        ok: true,
        ask: 'run-charged',
        standing: runChargeStandingOf(d, { accountState: fromBase64(ask.accountState), proposal: ask.proposal })
      };
    default:
      return undefined;
  }
};
