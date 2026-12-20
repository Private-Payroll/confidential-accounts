/** Whether the company's account is on the chain, and what its kept transactions say, read on this device. */
import * as L from '@midnightntwrk/ledger-v9';
import { describe, expect, it } from 'vitest';

import { aWorkerOnThePageThread } from '../../../src/testing/a-worker-answering-on-the-page-thread.js';
import { workerDepsWith } from '../../../src/testing/a-worker-built-with-only-what-a-test-hands-it.js';
import {
  aCoinMadeAndSpent,
  aCoinPaid,
  aProvenPut,
  callsIn,
  noIntent,
  publicMoney,
  type Unproven
} from '../../../src/wiring/a-transaction-the-ledger-built.test-support.js';
import type { TransactionReader } from './transaction-read-here.js';
import { newestTimeToLive, readTransaction } from './vault-builder.js';
import { accountPresenceAt, type VaultChainSource } from './vault-on-chain-here.js';
import { anIndexer } from './vault-on-chain-here.test-support.js';
import { vaultBuilderOver } from './vault-worker-client.js';

describe("WHETHER THE COMPANY'S ACCOUNT IS ON THE CHAIN, READ ON THIS DEVICE BY THE CHAIN'S OWN TIME", () => {
  const INDEXER = 'https://indexer.example/api/v4/graphql';
  const answering =
    (status: number, body: unknown): typeof fetch =>
    async () =>
      new Response(JSON.stringify(body), { status });
  const BLOCK = { height: 950444, timestamp: 1_792_492_326_000 };
  const [VAULT, OTHER, THIRD] = ['ab'.repeat(32), 'ef'.repeat(32), 'cd'.repeat(32)];

  it('SAYS NOT HELD ONLY ON A CLEAN ANSWER THAT NAMES THE NEWEST BLOCK AND HOLDS NO CONTRACT, AND HELD WHEN IT HOLDS ONE', async () => {
    /* RED WHEN: an indexer that holds no contract at the address is read as held, or its block time is lost. */
    expect(
      await accountPresenceAt(
        INDEXER,
        'ab'.repeat(32),
        answering(200, { data: { block: BLOCK, contractAction: null } })
      )
    ).toEqual({ held: false, blockHeight: BLOCK.height, blockTime: BLOCK.timestamp });
    expect(
      await accountPresenceAt(
        INDEXER,
        'ab'.repeat(32),
        answering(200, { data: { block: BLOCK, contractAction: { __typename: 'ContractCall' } } })
      )
    ).toEqual({ held: true, blockHeight: BLOCK.height, blockTime: BLOCK.timestamp });
  });

  it('THROWS, NEVER SAYS NOT HELD, WHEN THE INDEXER IS DOWN, REFUSES, NAMES NO BLOCK OR DOES NOT ANSWER FOR THE ADDRESS', async () => {
    const cases: [string, typeof fetch][] = [
      ['a server error', answering(503, { data: { block: BLOCK, contractAction: null } })],
      ['an error in the reply', answering(200, { errors: [{ message: 'x' }], data: null })],
      ['no data', answering(200, {})],
      ['no block', answering(200, { data: { block: null, contractAction: null } })],
      ['a block with no time', answering(200, { data: { block: { height: 1 }, contractAction: null } })],
      ['no answer for the address', answering(200, { data: { block: BLOCK } })],
      [
        'a network failure',
        (async () => {
          throw new Error('offline');
        }) as typeof fetch
      ]
    ];
    /* RED WHEN: any failure of the read is taken for "no contract here", which sets a landed creation aside. */
    for (const [what, f] of cases) await expect(accountPresenceAt(INDEXER, 'ab'.repeat(32), f), what).rejects.toThrow();
  });

  /** The same transaction with each intent's deadline moved to the next of `ttls`: the ledger keeps its identifiers. */
  const withDeadlines = (tx: Unproven, ...ttls: number[]): Unproven => {
    const moved = L.Transaction.deserialize<L.SignatureEnabled, L.PreProof, L.PreBinding>(
      'signature',
      'pre-proof',
      'pre-binding',
      tx.serialize()
    );
    const intents = moved.intents ?? new Map<number, L.UnprovenIntent>();
    [...intents].forEach(([segment, intent], i) => {
      intent.ttl = new Date(ttls[i] ?? ttls[0]!);
      intents.set(segment, intent);
    });
    moved.intents = intents;
    return moved;
  };
  type Held = Unproven | L.Transaction<L.SignatureEnabled, L.PreProof, L.Binding>;
  /** A reader handing back the transaction each byte names, finished or not yet bound; anything else is no transaction. */
  const readerOf = (bound: Map<number, Held>, notBound: Map<number, Held> = new Map()): TransactionReader => ({
    ledger: {
      Transaction: {
        deserialize: (_s, _p, b, bytes) => {
          const tx = (b === 'binding' ? bound : notBound).get(bytes[0] ?? -1);
          if (tx === undefined) throw new Error('not a transaction');
          return tx;
        }
      },
      entryPointHash: L.entryPointHash
    }
  });
  const byte = (n: number) => new Uint8Array([n]);
  /** A transaction whose one deadline, as its bytes hold it, lies past any date: its seconds widened from six bytes to seven. */
  const pastAnyDate = (): Unproven => {
    const at = L.Transaction.fromParts(
      'undeployed',
      undefined,
      undefined,
      L.Intent.new(new Date(0x012345678901 * 1000))
    );
    const bytes = Buffer.from(at.serialize()).toString('hex');
    const ttl = bytes.indexOf('0101010b018967452301');
    if (ttl < 2) throw new Error('the ledger no longer writes a deadline as this test reads it');
    const longer = (parseInt(bytes.slice(ttl - 2, ttl), 16) + 4).toString(16);
    const wide = `${bytes.slice(0, ttl - 2)}${longer}0101010f01896745230140${bytes.slice(ttl + 20)}`;
    return L.Transaction.deserialize('signature', 'pre-proof', 'pre-binding', Buffer.from(wide, 'hex'));
  };
  const segmentsOf = (tx: Unproven) => [...(tx.intents ?? new Map<number, unknown>()).keys()];

  it('READS THE NEWEST TIME TO LIVE OF THE KEPT TRANSACTIONS FROM THEIR BYTES, AND NULL WHEN ANY CANNOT BE READ', () => {
    const reader = readerOf(
      new Map<number, Held>([
        [1, withDeadlines(callsIn([]), 1_000)],
        [2, withDeadlines(callsIn([]), 5_000)],
        [4, noIntent()]
      ])
    );
    /* RED WHEN: the earlier of the two times is taken, so a step still live is counted as run out. */
    expect(newestTimeToLive(reader, [byte(1), byte(2)])).toBe(5_000);
    /* RED WHEN: bytes that are no transaction, or one with no intent, are read as a transaction that has run out. */
    expect(newestTimeToLive(reader, [byte(1), byte(3)])).toBeNull();
    expect(newestTimeToLive(reader, [byte(2), byte(4)])).toBeNull();
    expect(newestTimeToLive(reader, [])).toBeNull();
  });

  it('READS A TRANSACTION AS FINISHED OR NOT YET BOUND, WITH ITS IDENTIFIERS, ITS EARLIEST TIME TO LIVE AND THE PART EACH CALL RUNS IN', () => {
    /* The deposit's own intent lives an hour; the fee merged in beside it, twenty minutes. */
    const deposit = new TextEncoder().encode('depositUnshielded');
    const finished = withDeadlines(callsIn([[VAULT, deposit]], { secondIntent: [] }), 60_000, 20_000).bind();
    const unbound = withDeadlines(
      callsIn([
        [OTHER, 'payout', { guaranteed: null, fallible: {} }],
        [THIRD, 'split', { fallible: {} }]
      ]),
      9_000
    );
    const [part] = segmentsOf(unbound);
    /* RED WHEN: a transaction the service merged its fee into is read as living as long as the deposit's own part, or cannot be read at all. */
    expect(readTransaction(readerOf(new Map([[1, finished]])), byte(1))).toEqual({
      identifiers: finished.identifiers(),
      timeToLive: 20_000,
      calls: [{ address: VAULT, entryPoint: 'depositUnshielded', segments: [0] }],
      claims: expect.any(Array),
      coinsForContracts: [],
      publicTakes: [],
      publicDeposits: [{ vault: VAULT, refused: 'not-one-token' }]
    });
    /* RED WHEN: a transaction proved and not yet bound cannot be read, so a payment cannot name itself before it is sent. */
    expect(readTransaction(readerOf(new Map(), new Map([[1, unbound]])), byte(1))).toEqual({
      identifiers: unbound.identifiers(),
      timeToLive: 9_000,
      calls: [
        { address: OTHER, entryPoint: 'payout', segments: [part] },
        { address: THIRD, entryPoint: 'split', segments: [0, part] }
      ],
      claims: expect.any(Array),
      coinsForContracts: [],
      publicTakes: [],
      publicDeposits: []
    });
    /* RED WHEN: bytes that are no transaction are read as a transaction that has run out. */
    expect(readTransaction(readerOf(new Map()), byte(1))).toBeNull();
    /* RED WHEN: a transaction with no intent, or with a deadline past any date, is read as one with a time to live. */
    expect(readTransaction(readerOf(new Map([[1, noIntent()]])), byte(1))?.timeToLive).toBeNull();
    expect(readTransaction(readerOf(new Map([[1, pastAnyDate()]])), byte(1))?.timeToLive).toBeNull();
    /* RED WHEN: the step of a company's creation whose fee sits in an intent of its own is read as already run out. */
    expect(newestTimeToLive(readerOf(new Map([[1, finished]])), [byte(1)])).toBe(20_000);
  });

  it('READS EVERY PRIVATE COIN A TRANSACTION CREATES FOR A CONTRACT AND EVERY PUBLIC TOKEN ITS CALLS TAKE IN, AND SAYS SO WHEN A CALL TAKES IN A TOKEN THAT IS NOT PUBLIC', () => {
    const colour = 'cd'.repeat(32);
    /* The vault's coin, the wallet's own change (no contract), and a coin made and spent inside the transaction for another contract. */
    const vaultsCoin = aCoinPaid(1n, VAULT);
    const madeAndSpent = aCoinMadeAndSpent(OTHER);
    const tx = callsIn([[VAULT, 'depositUnshielded', { guaranteed: { unshieldedInputs: publicMoney(40n, colour) } }]], {
      guaranteedOffer: vaultsCoin.merge(aCoinPaid(2n)),
      fallibleOffer: madeAndSpent
    });
    const read = readTransaction(readerOf(new Map([[1, tx]])), byte(1));
    /* RED WHEN: a coin created for a contract in either part is missed, the wallet's change is counted as one, or a coin made and spent inside the transaction reads as one its contract holds. */
    expect(read?.coinsForContracts).toEqual([
      { contract: VAULT, commitment: vaultsCoin.outputs[0]!.commitment },
      { contract: OTHER, commitment: madeAndSpent.transients[0]!.commitment, madeAndSpent: true }
    ]);
    /* RED WHEN: a public token a call takes in is not read. */
    expect(read?.publicTakes).toEqual([{ address: VAULT, entryPoint: 'depositUnshielded', colour, amount: '40' }]);
    const shieldedTake = callsIn([
      [VAULT, 'deposit', { guaranteed: { unshieldedInputs: new Map([[L.shieldedToken(), 1n]]) } }]
    ]);
    /* RED WHEN: a call taking in a token that is not public is read as one that takes nothing. */
    expect(readTransaction(readerOf(new Map([[1, shieldedTake]])), byte(1))?.publicTakes).toBeNull();
  });

  it('IS ANSWERED BY THE WORKER FROM THE INDEXER THE ASK NAMES, WITH THE TIME TO LIVE OF THE TRANSACTIONS ASKED ABOUT', async () => {
    const at: unknown[] = [];
    const proven = aProvenPut();
    const ttl = Math.min(
      ...[...(proven.intents ?? new Map<number, L.Intent<L.SignatureEnabled, L.Proof, L.PreBinding>>()).values()].map(
        (i) => i.ttl.getTime()
      )
    );
    const source: VaultChainSource = {
      ...anIndexer(null),
      accountPresence: async () => ({ held: false, blockHeight: 7, blockTime: 99_000 })
    };
    const client = vaultBuilderOver(
      aWorkerOnThePageThread(async () =>
        workerDepsWith({
          chainSourceAt: (i) => {
            at.push(i);
            return source;
          }
        })
      ),
      'undeployed'
    );
    const indexer = { indexerUri: 'https://wallet-named.example/api', indexerWsUri: 'wss://wallet-named.example/ws' };
    /* RED WHEN: the worker reads the chain at another indexer than the one the ask names, or drops the time to live. */
    expect(
      await client.accountPresence!({
        account: 'ab'.repeat(32),
        indexer,
        transactions: [Buffer.from(proven.serialize()).toString('base64')]
      })
    ).toEqual({ held: false, blockHeight: 7, blockTime: 99_000, ttl });
    expect(at).toEqual([indexer]);
  });
});
