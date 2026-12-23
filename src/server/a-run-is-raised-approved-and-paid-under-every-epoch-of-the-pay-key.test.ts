/**
 * A run raised after the company's pay key changed is raised under the newest key, and no device raises, approves or
 * pays a payment the account, or the account it replaces, records under any epoch's key. Over real HTTP.
 */
import './a-leg-is-raised-on-the-device.test-support.js';

import { pureCircuits } from 'vaults-contracts/account';
import { NIGHT } from 'vaults-core/core/assets.js';
import { fromHex, type Hex, toHex } from 'vaults-core/core/crypto.js';
import { newNonceSecret } from 'vaults-core/midnight/company-nonce-secret.js';
import { payRecordNonceOf } from 'vaults-core/midnight/run-keys.js';
import { unshieldedPayeeFor } from 'vaults-core/testing/payees.js';
import { vaultDetails } from 'vaults-core/testing/vault-details.js';
import { openTheRoundHere } from 'vaults-web-shared/governed-call-on-device.js';
import { legToPayHere } from 'vaults-web-shared/payments-made-here.js';
import { raiseRetryOnDevice, raiseRunOnDevice } from 'vaults-web-shared/payroll-run-on-device.js';
import { drawRunHere } from 'vaults-web-shared/run-drawn-here.js';
import { refuseWhatThisDeviceDidNotMake } from 'vaults-web-shared/what-this-device-made.js';
import { describe, expect } from 'vitest';

import { TEST_NETWORK_COLOUR } from '../testing/a-test-network.js';
import { ADA, BO, CO } from './a-company-of-two-seats.test-support.js';
import {
  AFTER,
  aPayee,
  atTime,
  drawingOn,
  holdingPayKeys,
  it,
  knobs,
  legOf,
  movements,
  movementsBefore,
  NETWORK,
  nextPeriod,
  PAY_RECORD_KEY,
  PAYING,
  RAISE,
  raisingOn,
  recordsOn,
  RETRY,
  runId,
  storedFor,
  theChainNow
} from './a-leg-is-raised-on-the-device.test-support.js';

const CHECKS = {
  runPayload: pureCircuits.runPayload,
  vaultDetails,
  payKeyCommitmentOf: pureCircuits.payKeyCommitmentOf,
  retrySaltOf: pureCircuits.retrySaltOf
};

/* The chain's pay key changes: one more epoch, which every later case in this file finds on the chain. */
const theKeyChanges = (): void => {
  knobs.laterPayKeys = [...knobs.laterPayKeys, newNonceSecret()];
};
const keyOfEpoch = (epoch: number): Hex => (epoch === 0 ? PAY_RECORD_KEY : knobs.laterPayKeys[epoch - 1]!);
/* A device holding the pay key of every epoch on the chain, but those `missing`. */
const holdingEvery = (missing: readonly number[] = []) =>
  holdingPayKeys(knobs.laterPayKeys.filter((_, i) => !missing.includes(i + 1)));

/* The entry the account records once the leg's person `i` is paid under the leg's own pay key. */
const paidUnderTheLegsKey = async (i: number): Promise<string> => {
  const leg = await legOf(runId);
  const nonce = payRecordNonceOf(keyOfEpoch(leg.payKeyEpoch), leg.records![i]!);
  return toHex(pureCircuits.paidOnceOf(fromHex(nonce))).toLowerCase();
};

/* A leg raised under the chain's newest pay key, then the key changed, and a retry of its second person raised. */
const aRetryAfterTheKeyChanged = async () => {
  await raiseRunOnDevice(raisingOn(ADA), { runId, ...RAISE, viewingKey: holdingEvery() });
  theKeyChanges();
  return raiseRetryOnDevice(raisingOn(ADA, AFTER), { runId, ...RETRY, viewingKey: holdingEvery(), indices: [1] });
};

describe("A RUN AND A RETRY ARE RAISED UNDER THE CHAIN'S NEWEST PAY KEY", () => {
  it("A RETRY RAISED AFTER THE KEY CHANGED PAYS UNDER THE NEW KEY, NOT ITS LEG'S", async () => {
    /* RED WHEN: the retry seals its receipts under the newest key alone, so a retry of a leg raised under an older key is refused. */
    await expect(aRetryAfterTheKeyChanged()).resolves.toBeDefined();
    const leg = await legOf(runId);
    /* RED WHEN: the retry is raised under its leg's epoch, so its person's payment repeats the leg's. */
    expect(leg.retries?.[0]?.payKeyEpoch).toBe(leg.payKeyEpoch + 1);
    expect(leg.retries?.[0]?.leaves[0]).not.toBe(leg.leaves[1]);
  });

  it('A LEG RAISED ON A CHAIN OF SEVERAL PAY KEYS IS RAISED UNDER THE NEWEST', async () => {
    theKeyChanges();
    await raiseRunOnDevice(raisingOn(ADA), { runId, ...RAISE, viewingKey: holdingEvery() });
    /* RED WHEN: the raise takes any epoch but the chain's newest. */
    expect((await legOf(runId)).payKeyEpoch).toBe(knobs.laterPayKeys.length);
  });
});

describe('NO DEVICE RAISES, APPROVES OR PAYS A PAYMENT RECORDED UNDER ANY EPOCH OF THE PAY KEY', () => {
  it("A RETRY OF A PERSON PAID UNDER THE LEG'S KEY IS NOT RAISED UNDER A NEWER ONE", async () => {
    await raiseRunOnDevice(raisingOn(ADA), { runId, ...RAISE, viewingKey: holdingEvery() });
    movements.add(await paidUnderTheLegsKey(1));
    theKeyChanges();
    /* RED WHEN: a raise checks the person's payment only under the newest key. */
    await expect(
      raiseRetryOnDevice(raisingOn(ADA, AFTER), { runId, ...RETRY, viewingKey: holdingEvery(), indices: [1] })
    ).rejects.toThrow(/already recorded as paid/u);
  });

  it("A RETRY WHOSE PERSON IS PAID UNDER THE LEG'S KEY AFTER IT WAS RAISED IS NOT APPROVED OR PAID", async () => {
    const retry = await aRetryAfterTheKeyChanged();
    movements.add(await paidUnderTheLegsKey(1));
    const opened = await atTime(AFTER, () =>
      openTheRoundHere(storedFor(BO), CO, retry.id, holdingEvery(), false, recordsOn(BO))
    );
    /* RED WHEN: an approval checks the person's payment only under the newest key. */
    expect(() => refuseWhatThisDeviceDidNotMake(CHECKS, opened, theChainNow(), 'approve')).toThrow(
      /already recorded as paid/u
    );
    /* RED WHEN: a payment checks only the leaves the retry pays, which under the newer key are new. */
    await expect(
      atTime(AFTER, () => legToPayHere(recordsOn(BO), CO, runId, holdingEvery(), PAYING, undefined, retry.id))
    ).rejects.toThrow(/already recorded as paid/u);
  });

  it("AN ENTRY THE WALLET SAYS THE REPLACED ACCOUNT HOLDS, ASKED UNDER THIS ACCOUNT'S OWN KEYS, STOPS THE APPROVAL AND THE PAYMENT ALIKE", async () => {
    const retry = await aRetryAfterTheKeyChanged();
    movementsBefore.add(await paidUnderTheLegsKey(1));
    const opened = await atTime(AFTER, () =>
      openTheRoundHere(storedFor(BO), CO, retry.id, holdingEvery(), false, recordsOn(BO))
    );
    /* RED WHEN: an entry the wallet reports in the replaced account is not counted as paid. */
    expect(() => refuseWhatThisDeviceDidNotMake(CHECKS, opened, theChainNow(), 'approve')).toThrow(
      /already recorded as paid/u
    );
    await expect(
      atTime(AFTER, () => legToPayHere(recordsOn(BO), CO, runId, holdingEvery(), PAYING, undefined, retry.id))
    ).rejects.toThrow(/already recorded as paid/u);
  });

  it('A DEVICE THAT REACHES NO KEY OF THE NEWEST EPOCH NEITHER APPROVES NOR PAYS', async () => {
    /* No wrap of its own, no copy and no founding record: holding the newest key would walk back to every earlier one. */
    const retry = await aRetryAfterTheKeyChanged();
    const newest = knobs.laterPayKeys.length;
    const lacking = holdingEvery([newest]);
    const missing = /does not hold the company's newest pay key/u;
    /* RED WHEN: a device lacking the newest key checks a run with the earlier keys it does hold. */
    await expect(
      atTime(AFTER, () => openTheRoundHere(storedFor(BO), CO, retry.id, lacking, false, recordsOn(BO)))
    ).rejects.toThrow(missing);
    await expect(
      atTime(AFTER, () => legToPayHere(recordsOn(BO), CO, runId, lacking, PAYING, undefined, retry.id))
    ).rejects.toThrow(missing);
  });
});

/* Last, because the public payee stays on the company's roster. */
describe("A RUN'S LEGS RAISED UNDER DIFFERENT EPOCHS OF THE PAY KEY", () => {
  it("A SECOND LEG RAISED AFTER THE KEY CHANGED SEALS THE FIRST LEG'S RECEIPTS UNDER THE FIRST LEG'S KEY", async () => {
    await aPayee(66, 66, { address: unshieldedPayeeFor('66'.repeat(32), NETWORK).bech32, asset: NIGHT });
    const drawn = (await drawRunHere(drawingOn(ADA), { period: nextPeriod() })).id;
    const own = { runId: drawn, ...RAISE, viewingKey: holdingEvery(), asset: TEST_NETWORK_COLOUR };
    await raiseRunOnDevice(raisingOn(ADA), own);
    const first = (await legOf(drawn)).payKeyEpoch;
    theKeyChanges();
    const second = { runId: drawn, ...RAISE, viewingKey: holdingEvery(), asset: NIGHT, form: 'unshielded' as const };
    /* RED WHEN: the raise hands its receipts only the newest key, so a run with a leg under an older epoch cannot raise another. */
    await expect(raiseRunOnDevice(raisingOn(ADA), second)).resolves.toBeDefined();
    expect(first).toBe(knobs.laterPayKeys.length - 1);
  });
});
