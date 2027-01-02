// @vitest-environment jsdom
/** A payment whose page was killed as it left, looked at again by the wallet opened next, over a pretend chain with real DUST. */
import { dustNullifier } from '@midnightntwrk/ledger-v9';
import { TEST_MNEMONIC } from '@midnightntwrk/testkit-js';
import type { FinalizedTx } from '@midnightntwrk/wallet-sdk';
import { Buffer as PolyfillBuffer } from 'buffer/';
import { addressFor, identityFromWords, newSecret } from 'midnight-identity';
import { LANDS_BY_MARGIN_MS } from 'vaults-core/midnight/intent-lifetime.js';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { NETWORK } from '../config.js';
import { aBrowserWith } from '../testing/open-wallet.js';
import { dustSecretKeyFor } from './dust.js';
import { readSends, sendRecordsFor } from './pending.js';
import { type Rehearsal, rehearsalDoors, startRehearsal } from './rehearsal.js';
import type { ChainReader } from './seen-on-the-chain.js';
import { parseRecipient, type Recipient, type SendState } from './send.js';
import { runSend } from './send-engine.js';
import type { PendingSend } from './send-record.js';
import { unshieldedKeystoreFor } from './unshielded.js';
import { whatBecameOf } from './what-became-of-a-send.js';

Object.assign(globalThis, { Buffer: PolyfillBuffer });

const ours = identityFromWords(TEST_MNEMONIC);
const secret = newSecret();
const recipient = parseRecipient(unshieldedKeystoreFor(ours, 2).getBech32Address().asString(), NETWORK);
const PLAN = { recipient, stars: 1_500_000n };
const running: Rehearsal[] = [];

beforeEach(async () => {
  await aBrowserWith(secret);
});
afterEach(async () => {
  vi.restoreAllMocks();
  for (const one of running.splice(0).reverse()) await one.stop();
});

const aWalletOn = async (options: Parameters<typeof startRehearsal>[2] = {}): Promise<Rehearsal> => {
  const one = await startRehearsal(ours, 0, options);
  running.push(one);
  return one;
};

/** Pays until the payment is handed to the network, which `network` stands for and never answers, and kills the page there. */
async function cutOff(
  network: (tx: FinalizedTx, handOver: (tx: FinalizedTx) => void) => void,
  to: Recipient = recipient
) {
  const wallet = await aWalletOn();
  const { facade } = wallet;
  const submit = facade.submitTransaction.bind(facade);
  let kill: () => void = () => undefined;
  const killed = new Promise<void>((resolve) => {
    kill = resolve;
  });
  vi.spyOn(facade, 'submitTransaction').mockImplementation((tx) => {
    network(tx, (handed) => void submit(handed).finally(kill));
    return new Promise(() => undefined);
  });
  const doors = { ...rehearsalDoors(ours, 0), facade: async () => facade, pending: sendRecordsFor(secret, 0) };
  const sending = runSend(doors, { ...PLAN, recipient: to }, (state: SendState) => {
    if (state.name === 'confirm') sending.confirm();
  });
  const record = await vi.waitFor(async () => {
    const [one] = (await readSends(secret)).records;
    if (one === undefined) throw new Error('nothing is written down yet');
    return one;
  }, 30_000);
  await vi.waitFor(() => expect(facade.submitTransaction).toHaveBeenCalled());
  sending.detach();
  return { wallet, record, killed };
}

/** The pretend chain once its time is past the payment's deadline, or as one that shows no payment. */
const pastTheDeadline = ({ chain }: Rehearsal, record: PendingSend, isBlind = false): ChainReader => {
  let height = 100;
  return {
    status: isBlind ? async () => ({ found: false }) : chain.status,
    newestBlock: async () => ({ height: (height += 1), time: record.ttlAt + LANDS_BY_MARGIN_MS + 1 })
  };
};

type Dust = Awaited<ReturnType<Rehearsal['facade']['waitForSyncedState']>>['dust'];
/** The coins a wallet holds, those set aside among them, by the ledger's own name for the spend of each. */
const held = ({ totalCoins }: Dust): ReadonlySet<bigint> =>
  new Set(totalCoins.map(({ token }) => dustNullifier(token, dustSecretKeyFor(ours, 0))));

/** The wallet opened next, over the same chain, with two passes over its DUST as it stands. */
async function openedNext({ simulator }: Rehearsal) {
  const { facade } = await aWalletOn({ simulator, withoutDust: true });
  const { dust } = await facade.waitForSyncedState();
  const reading = (readTo: bigint) => ({ lookedFrom: 0n, readTo, unspent: held(dust) });
  return { facade, dustReadings: () => [reading(200n), reading(201n)] };
}

/** As a chain numbers its blocks, which the pretend one does not. */
const from = (record: PendingSend): PendingSend => ({ ...record, fromBlock: '90' });

it('killed before the hand-over, it is told as never gone through, and may be made again', async () => {
  const { wallet, record } = await cutOff(() => undefined);
  expect(record.feeSpent).not.toHaveLength(0);
  const look = whatBecameOf(from(record), pastTheDeadline(wallet, record));
  const outcome = await look(await openedNext(wallet));
  /* RED WHEN: the marks written down of its fee are not those its DUST goes by in the wallet opened next. */
  expect(outcome).toMatchObject({ name: 'never' });
  if (outcome === null) return;
  const records = sendRecordsFor(secret, 0);
  await records.settle(record.key, outcome);
  expect([
    ...(await records.atThePress({ recipientBech32: record.recipientBech32, stars: PLAN.stars })).keys()
  ]).toEqual([record.key]);
}, 60_000);

it('killed after the hand-over, before its answer, it is told as sent', async () => {
  const { wallet, record, killed } = await cutOff((tx, handOver) => handOver(tx));
  await killed;
  const next = await openedNext(wallet);
  expect(await whatBecameOf(from(record), pastTheDeadline(wallet, record))(next)).toMatchObject({ name: 'sent' });
  /* RED WHEN: an indexer that hides a payment that landed has it told as safe to pay again: its DUST is gone. */
  const blind = whatBecameOf(from(record), pastTheDeadline(wallet, record, true));
  expect(await blind(next)).toBeNull();
  expect(await blind(next)).toMatchObject({ name: 'unconfirmed', feeGone: true });
}, 60_000);

it('its DUST, still set aside by the wallet that sent it, counts as unspent', async () => {
  const { wallet, record } = await cutOff(() => undefined);
  const { dust } = await wallet.facade.waitForSyncedState();
  expect(dust.pendingCoins).not.toHaveLength(0);
  /* RED WHEN: DUST held for a payment that never left reads as spent by it. */
  expect((record.feeSpent ?? []).every((coin) => held(dust).has(BigInt(coin)))).toBe(true);
}, 60_000);

it('is written down with the part of the transaction its money sits in, in public and in private', async () => {
  const [payment] = [(await cutOff(() => undefined)).record];
  /* RED WHEN: a transaction applied in part is judged by the part of the fee, or by none. */
  expect(payment.parts).toHaveLength(1);
  expect(payment.parts).not.toContain(0);
  await sendRecordsFor(secret, 0).takeBack(payment.key);
  const to = parseRecipient(addressFor(ours.moneyAt(2).zswap, NETWORK).bech32, NETWORK);
  expect((await cutOff(() => undefined, to)).record.parts).toEqual([0]);
}, 90_000);
