/* A check that files nothing reads each line of the vault's deposit journal by the sealed coin reader: a line whose
 * value is not a whole amount names no coin, and is neither judged nor asked about. */
import { describe, expect, it } from 'vitest';

import { recordsKeypairFrom } from '../../../src/midnight/company-nonce-secret.js';
import type { WireRecord } from '../../../src/midnight/sealed-record-wire.js';
import { MemorySealedPoolStore, sealPool } from '../../../src/midnight/vault-pool.js';
import { readerOf } from '../../../src/testing/a-seat-that-opens-its-own-copy.js';
import { checkWhatThisBrowserDeposited } from './check-what-this-browser-sent.js';
import {
  ACCOUNT,
  ADA,
  builder,
  indexerOf,
  inFlightInMemory,
  LABEL,
  nothingToCheck,
  pacing,
  serviceFrom,
  VAULT,
  view,
  walletReadsTheVault
} from './vault-operation.test-support.js';
import type { PaymentInFlight } from './vault-payment-in-flight.js';
import { openCompanyVaultPool } from './vault-pool-opened.js';
import type { DepositInFlight } from './vault-private-deposit.js';
import type { VaultBuilderClient } from './vault-worker-client.js';

const wrapping = recordsKeypairFrom(new Uint8Array(32).fill(7));
const me = {
  signerId: ADA.seat,
  wrappingSecret: wrapping.secret,
  companyKey: new Uint8Array(32).fill(7),
  ownCopy: ADA.open
};
const signers = async () => [{ id: ADA.seat, wrappingPublicKey: wrapping.publicKey }];
const NOW = Date.parse('2026-11-07T09:00:00Z');
const TOKEN = 'ab'.repeat(32);

/** A browser that keeps no deposit of its own, on a vault the chain shows, counting the coins it asks the worker about. */
const aPage = async () => {
  const kept = new Map<WireRecord, MemorySealedPoolStore>();
  const records = (r: WireRecord) => kept.get(r) ?? kept.set(r, new MemorySealedPoolStore()).get(r)!;
  const service = serviceFrom([], [], {
    chain: async () => view({ heldByCommittee: true, started: true, state: 'AAAA', notes: [], everCreated: [] })
  });
  const asked: string[] = [];
  const b: VaultBuilderClient = {
    ...builder([]),
    commitments: async (i) => {
      asked.push(i.coin.nonce);
      return { output: `out:${i.coin.nonce}`, held: `held:${i.coin.nonce}` };
    }
  };
  const doors = {
    ...pacing,
    ...walletReadsTheVault,
    service,
    indexer: indexerOf(service),
    me,
    myRecordsKey: 'ff'.repeat(32),
    records,
    signers,
    company: LABEL,
    account: ACCOUNT,
    builder: b,
    clock: () => NOW,
    inFlight: inFlightInMemory<DepositInFlight>(),
    payments: inFlightInMemory<PaymentInFlight>(),
    pay: async (): Promise<never> => {
      throw new Error('a check that files nothing sends nothing');
    }
  };
  await openCompanyVaultPool(doors, VAULT, nothingToCheck, async () => [readerOf(ADA)]);
  return { doors, records, asked };
};

describe('A DEPOSIT JOURNAL LINE THAT NAMES NO COIN', () => {
  it('is not judged as the newest deposit filed for the vault, and its coin is never asked about', async () => {
    const page = await aPage();
    const filedAt = new Date(NOW - 5 * 60_000).toISOString();
    const coin = { nonce: 'c1'.repeat(32), token: TOKEN, value: 9n, attemptedAt: filedAt };
    const notACoin = { nonce: 'c2'.repeat(32), token: TOKEN, value: '9', attemptedAt: filedAt };
    await page
      .records('deposit-journal')
      .put(VAULT, sealPool(VAULT, { notes: [coin, notACoin] }, await signers(), 1, 'deposit-journal'));
    const found = await checkWhatThisBrowserDeposited(page.doors, VAULT, { files: false });
    /* RED WHEN: a line whose value is not a whole amount is judged as a coin, though the journal's own open refuses it. */
    expect(found.deposit).toEqual({ state: 'none' });
    expect(page.asked).toEqual([coin.nonce]);
    expect(found.alsoJournalled?.map((e) => [e.state, e.checked?.value])).toEqual([['journalled-not-seen', 9n]]);
  });
});
