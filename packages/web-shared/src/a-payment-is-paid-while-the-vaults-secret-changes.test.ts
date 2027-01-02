/**
 * While a vault's secret changes its money still moves: until the company's records hold the new secret, payments, merges and carries take it from this signer's own copy on the chain.
 * A record a wallet kept is never filed over a newer one that carries more secrets.
 */
import { toHex } from 'vaults-core/core/crypto.js';
import { messageOf } from 'vaults-core/core/what-was-thrown.js';
import {
  newNonceSecret,
  openNonceSecrets,
  rotateNonceSecret,
  startNonceSecret
} from 'vaults-core/midnight/company-nonce-secret.js';
import { vaultNoteCommitment } from 'vaults-core/midnight/note-index.js';
import { sealSecretCopy, type SecretReader } from 'vaults-core/midnight/on-chain-seal.js';
import { PaymentJournalInStore } from 'vaults-core/midnight/vault-journal.js';
import { MemorySealedPoolStore, type SealedPoolStore } from 'vaults-core/midnight/vault-pool.js';
import { aSeat, readerOf } from 'vaults-core/testing/a-seat-that-opens-its-own-copy.js';
import { describe, expect, it } from 'vitest';

import type { CreateVaultDoors } from './vault-doors.js';
import {
  ADA,
  anUnsetNewerSecret,
  aPrivatePaymentOut,
  builder as unansweredWorker,
  eventsOfAPayment,
  filedAlready,
  indexerOf,
  nothingToCheck,
  pacing,
  paymentEvents,
  readOnTheDevice,
  serviceFrom,
  startDoors,
  VAULT,
  type VaultCallsTaken,
  view,
  walletReadsTheVault
} from './vault-operation.test-support.js';
import { mergeNotesInCompanyVault, payPrivatelyFromCompanyVault } from './vault-pay-privately-and-merge.js';
import { PaymentNotYetSeen } from './vault-payment-in-flight.js';
import { settlePaymentInFlight } from './vault-payment-settled.js';
import { openCompanyVaultPool } from './vault-pool-opened.js';
import { heldSecretsOf } from './vault-secret-run-record.js';
import { recordSecretsOf } from './vault-secret-to-spend.js';

/** The secret the chain holds once the change has landed, which the company's records do not hold yet. */
const NEW_SECRET = '5e'.repeat(32);
const NOW_COMMITMENT = 'c1'.repeat(32);
const EARLIER_COMMITMENT = 'c0'.repeat(32);

/**
 * This signer's own copy on the chain, as the worker hands it back: `secret` sealed to their key under the commitment
 * the vault holds now, or none when it is null. Under the last commitment with every copy written there is none.
 */
const copyOnTheChain =
  (secret: string | null, written = NOW_COMMITMENT) =>
  async (i: { reader: string; of: 'commitment' | 'copies-written' }) =>
    i.of === 'commitment'
      ? {
          commitment: NOW_COMMITMENT,
          parts:
            secret === null
              ? null
              : sealSecretCopy({ vault: VAULT, secret, reader: i.reader, sealingKey: ADA.sealingKey }).map(toHex)
        }
      : { commitment: written, parts: null };

describe("A PAYMENT, A MERGE AND A CARRY WHILE THE VAULT'S SECRET CHANGES", () => {
  const { wrapping, signers, TOKEN, NOTE, order, setUp, landsWhenSent } = aPrivatePaymentOut();

  it("A PAYMENT IS PAID UNDER THE SECRET THE VAULT HOLDS NOW, FROM THIS SIGNER'S OWN COPY ON THE CHAIN, WHILE THE RECORDS' NEWEST IS THE ONE BEFORE IT", async () => {
    const t = await setUp();
    const b = t.doors(landsWhenSent());
    b.builder.secretIsTheVaults = async (i) => i.secret === NEW_SECRET;
    b.builder.ownChainCopy = copyOnTheChain(NEW_SECRET);
    let builtWith = '';
    const build = b.builder.payout;
    b.builder.payout = async (i) => {
      builtWith = i.secret;
      return build(i);
    };
    const done = await payPrivatelyFromCompanyVault(b, order());
    /* RED WHEN: the payment refuses, or builds under the records' newest secret, while the chain holds a newer one. */
    expect([builtWith, done.spent]).toEqual([NEW_SECRET, NOTE.nonce]);
    /* RED WHEN: a payment files the vault's secret on its way: the records follow the chain only by the filing that adds it. */
    expect((await b.records('nonce-secret').get(VAULT))!.version).toBe(1);
  });

  it("A MERGE IS MADE UNDER THE SECRET THE VAULT HOLDS NOW, FROM THIS SIGNER'S OWN COPY ON THE CHAIN", async () => {
    const A = { nonce: '02'.repeat(32), token: TOKEN, value: 120n, createdIn: '0e'.repeat(32) };
    const B = { nonce: '03'.repeat(32), token: TOKEN, value: 100n, createdIn: '0f'.repeat(32) };
    const merged = { nonce: 'e7'.repeat(32), token: TOKEN, value: 220n };
    const MERGED_IN = 'dc'.repeat(32);
    const t = await setUp([B, A], [`h${A.nonce.slice(1)}`, `h${B.nonce.slice(1)}`]);
    const lands: Pick<VaultCallsTaken, 'merge'> = {
      merge: async () => {
        paymentEvents.set(MERGED_IN, [
          { transactionHash: MERGED_IN, details: { tag: 'zswapInput' } },
          {
            transactionHash: MERGED_IN,
            details: {
              tag: 'zswapOutput',
              commitment: await vaultNoteCommitment(merged, VAULT),
              contract: VAULT,
              mtIndex: '13'
            }
          }
        ]);
      }
    };
    const b = t.doors(lands);
    b.builder.secretIsTheVaults = async (i) => i.secret === NEW_SECRET;
    b.builder.ownChainCopy = copyOnTheChain(NEW_SECRET);
    let builtWith = '';
    const build = b.builder.mergeNotes;
    b.builder.mergeNotes = async (i) => {
      builtWith = i.secret;
      return build(i);
    };
    const wire = (n: typeof A) => ({ nonce: n.nonce, token: n.token, value: n.value.toString() });
    await mergeNotesInCompanyVault(b, { vault: VAULT, notes: [wire(A), wire(B)] });
    /* RED WHEN: a merge refuses, or is built under the records' newest secret, while the chain holds a newer one. */
    expect(builtWith).toBe(NEW_SECRET);
  });

  it('WITH NO SECRET THE VAULT HOLDS HERE, A PAYMENT IS REFUSED BEFORE ANYTHING IS WRITTEN DOWN, SAYING WHICH WAIT IT IS AND WHAT ENDS IT', async () => {
    const notFiled =
      /neither the company's records nor a copy on the chain sealed to your key[^]*Nothing was sent\. A signer whose copy is on the chain can pay now/u;
    /* The third: a copy on the chain sealed to this signer that opens to a secret the vault does not hold, which any raiser can seal. */
    const cases: [string, string | null, RegExp][] = [
      [
        EARLIER_COMMITMENT,
        null,
        /sealed copies of it are still being written[^]*Nothing was sent\. The next action of a signer who raised or approved the vault's secret change writes them/u
      ],
      [NOW_COMMITMENT, null, notFiled],
      [NOW_COMMITMENT, 'ee'.repeat(32), notFiled]
    ];
    for (const [written, copied, says] of cases) {
      const t = await setUp();
      const b = t.doors(landsWhenSent());
      b.builder.secretIsTheVaults = async () => false;
      b.builder.ownChainCopy = copyOnTheChain(copied, written);
      const e = await payPrivatelyFromCompanyVault(b, order()).catch((x: Error) => x);
      /*
       * RED WHEN: the refusal does not say whether the copies are still being written or the records are behind, or what
       * ends it; or a copy on the chain is used without the vault's own check that it is the secret the vault holds.
       */
      expect(messageOf(e)).toMatch(says);
      expect(await t.journal()).toEqual([]);
      expect(t.log.filter((l) => l.startsWith('build'))).toEqual([]);
    }
  });

  /**
   * A payment of this signer's whole note, sent and not yet seen, which another device's merge of that note overtook,
   * made under `madeUnder`; `records` changes the company's records before it is settled. Answers how it settles.
   */
  const overtakenUnder = async (
    madeUnder: () => Promise<string>,
    records: (r: Parameters<typeof anUnsetNewerSecret>[0]) => Promise<void> = async () => undefined
  ) => {
    const B = { nonce: '04'.repeat(32), token: TOKEN, value: 300n, createdIn: '0e'.repeat(32) };
    const merged = { nonce: 'e7'.repeat(32), token: TOKEN, value: 800n };
    const bothNotes = [`h${NOTE.nonce.slice(1)}`, `h${B.nonce.slice(1)}`];
    const both = view({ heldByCommittee: true, started: true, notes: bothNotes });
    const afterMerge = view({
      heldByCommittee: true,
      started: true,
      notes: [`h${merged.nonce.slice(1)}`],
      state: 'AFTER'
    });
    const t = await setUp([NOTE, B], bothNotes);
    const first = t.doors({ payout: async () => ({ txRef: 'o', transactionHash: null }) }, [both]);
    await expect(payPrivatelyFromCompanyVault(first, order({}, { amount: '500' }))).rejects.toBeInstanceOf(
      PaymentNotYetSeen
    );
    /* Another device merged this payment's note first, under the secret the vault holds now, which only the chain shows. */
    await new PaymentJournalInStore(
      first.records('payment-journal'),
      VAULT,
      { id: ADA.seat, wrappingSecret: wrapping.secret },
      signers
    ).record(VAULT, {
      spent: { nonce: NOTE.nonce, token: TOKEN, value: 500n },
      further: [{ nonce: B.nonce, token: TOKEN, value: 300n }],
      step: 'merge',
      amount: 0n,
      attemptedAt: 'm'
    });
    paymentEvents.set('e8'.repeat(32), await eventsOfAPayment('e8'.repeat(32), merged));
    await records(first.records);
    const secret = await madeUnder();
    const later = t.doors({}, [afterMerge]);
    return settlePaymentInFlight(
      {
        ...later,
        builder: {
          ...later.builder,
          ownChainCopy: copyOnTheChain(NEW_SECRET),
          stepKept: async (i) => (i.secret === secret ? { nonce: merged.nonce, token: TOKEN, value: '800' } : null),
          commitments: async (i) => ({
            output: await vaultNoteCommitment(
              { nonce: i.coin.nonce, token: i.coin.token, value: BigInt(i.coin.value) },
              VAULT
            ),
            held: `h${i.coin.nonce.slice(1)}`
          })
        }
      },
      VAULT
    );
  };

  it('A STEP MADE UNDER THE SECRET THE VAULT HOLDS NOW, BEFORE THE RECORDS HOLD IT, IS FOUND TO HAVE OVERTAKEN A PAYMENT', async () => {
    /* RED WHEN: a step is looked for only under the records' newest secret, so one made under the chain's newer one is missed. */
    expect(await overtakenUnder(async () => NEW_SECRET)).toEqual({ state: 'overtaken' });
  });

  it("A STEP MADE UNDER A SECRET ONLY AN EARLIER FILED VERSION HOLDS IS FOUND TO HAVE OVERTAKEN A PAYMENT, AFTER THE VAULT'S SECRET HAS MOVED ON", async () => {
    let earlier = '';
    /* A newer version filed over it that does not carry it, and the chain's copy now under another secret. */
    const settled = await overtakenUnder(
      async () => earlier,
      async (records) => {
        earlier = await anUnsetNewerSecret(records);
      }
    );
    /* RED WHEN: a step is looked for under fewer secrets than a step is built with: the newest version's alone. */
    expect(settled).toEqual({ state: 'overtaken' });
  });
});

describe('A RECORD KEPT IN A WALLET, AND THE SECRET A CARRY MUST CARRY', () => {
  it('A RECORD KEPT IN A WALLET IS NEVER FILED OVER A NEWER ONE THAT CARRIES MORE SECRETS, EVEN WHILE THE CHAIN HOLDS THE KEPT ONE', async () => {
    const doors = await filedAlready();
    const kept = (await doors.records('nonce-secret').get(VAULT))!;
    const by = ADA;
    await doors
      .records('nonce-secret')
      .put(
        VAULT,
        rotateNonceSecret(
          kept,
          VAULT,
          by,
          { remaining: [readerOf(ADA)], leaving: [readerOf(aSeat(9))] },
          newNonceSecret(),
          0
        )
      );
    const service = serviceFrom(
      [view({ heldByCommittee: true, state: 'AAAA', nonceCommitment: '5c'.repeat(32), notes: [], everCreated: [] })],
      []
    );
    const wallet = {
      keep: async () => undefined,
      held: async () => ({ records: [kept], unread: 0 }),
      drop: async () => undefined
    };
    const s0 = (await recordSecretsOf(doors, VAULT))[0]!;
    const back = await openCompanyVaultPool(
      {
        ...pacing,
        ...walletReadsTheVault,
        ...doors,
        service,
        indexer: indexerOf(service),
        builder: { vaultOnChain: readOnTheDevice },
        secretKeptHere: wallet
      },
      VAULT,
      nothingToCheck,
      async () => [readerOf(ADA)],
      async (secret) => secret === s0
    );
    expect(back.secret).toBe(s0);
    /* RED WHEN: the kept record, one secret, is filed over the newer record's two: the secret change is undone in the records. */
    expect((await doors.records('nonce-secret').get(VAULT))!.version).toBe(2);
  });

  it('A RECORD KEPT IN A WALLET IS NEVER FILED OVER ONE OF AS MANY SECRETS WHOSE EARLIER SECRET IT LACKS, EVEN WHILE THE CHAIN HOLDS THE KEPT ONE', async () => {
    const doors = await filedAlready();
    const by = ADA;
    const me = [readerOf(ADA)];
    const filed = (await doors.records('nonce-secret').get(VAULT))!;
    await doors
      .records('nonce-secret')
      .put(VAULT, rotateNonceSecret(filed, VAULT, by, { remaining: me, leaving: [] }, newNonceSecret(), 0));
    const other = startNonceSecret(VAULT, me);
    const kept = rotateNonceSecret(other, VAULT, by, { remaining: me, leaving: [] }, newNonceSecret(), 0);
    const keptSecret = openNonceSecrets(kept, VAULT, by).secrets[1]!;
    const service = serviceFrom(
      [view({ heldByCommittee: true, state: 'AAAA', nonceCommitment: '5c'.repeat(32), notes: [], everCreated: [] })],
      []
    );
    await openCompanyVaultPool(
      {
        ...pacing,
        ...walletReadsTheVault,
        ...doors,
        service,
        indexer: indexerOf(service),
        builder: { vaultOnChain: readOnTheDevice },
        secretKeptHere: {
          keep: async () => undefined,
          held: async () => ({ records: [kept], unread: 0 }),
          drop: async () => undefined
        }
      },
      VAULT,
      nothingToCheck,
      async () => me,
      async (secret) => secret === keptSecret
    );
    /* RED WHEN: the kept record is weighed by how many secrets it holds, not which: the filed record's earlier secret leaves the records. */
    expect((await doors.records('nonce-secret').get(VAULT))!.version).toBe(2);
  });

  it('A RECORD KEPT IN A WALLET IS FILED AGAIN ONLY WHILE EVERY READER IT IS WRAPPED TO STAYS', async () => {
    const doors = await filedAlready();
    const by = ADA;
    const me = readerOf(ADA);
    const gone = readerOf(aSeat(9));
    const kept = rotateNonceSecret(
      (await doors.records('nonce-secret').get(VAULT))!,
      VAULT,
      by,
      { remaining: [me, gone], leaving: [] },
      newNonceSecret(),
      0
    );
    const keptSecret = openNonceSecrets(kept, VAULT, by).secrets[1]!;
    const service = serviceFrom(
      [view({ heldByCommittee: true, state: 'AAAA', nonceCommitment: '5c'.repeat(32), notes: [], everCreated: [] })],
      []
    );
    const open = (stayers: SecretReader[]) =>
      openCompanyVaultPool(
        {
          ...pacing,
          ...walletReadsTheVault,
          ...doors,
          service,
          indexer: indexerOf(service),
          builder: { vaultOnChain: readOnTheDevice },
          secretKeptHere: {
            keep: async () => undefined,
            held: async () => ({ records: [kept], unread: 0 }),
            drop: async () => undefined
          }
        },
        VAULT,
        nothingToCheck,
        async () => stayers,
        async (secret) => secret === keptSecret
      );
    await open([me]);
    /* RED WHEN: a kept record wrapped to a signer who has left is filed, so they open the vault's new secret from the records. */
    expect((await doors.records('nonce-secret').get(VAULT))!.version).toBe(1);
    await open([me, gone]);
    expect(
      (await doors.records('nonce-secret').get(VAULT))!.version,
      'RED WHEN: a kept record whose readers all stay is not filed'
    ).toBe(2);
  });

  it("A NEW VAULT'S FIRST SECRET IS FILED GOOD FOR THE ACCOUNT'S COUNT OF REMOVALS, READ BEFORE ITS READERS ARE CHECKED", async () => {
    const doors = startDoors();
    const order: string[] = [];
    const service = serviceFrom([view({ heldByCommittee: true, state: 'AAAA', notes: [], everCreated: [] })], []);
    await openCompanyVaultPool(
      {
        ...pacing,
        ...walletReadsTheVault,
        ...doors,
        service,
        indexer: indexerOf(service),
        builder: { vaultOnChain: readOnTheDevice }
      },
      VAULT,
      async () => {
        order.push('readers checked');
      },
      async () => [readerOf(ADA)],
      undefined,
      async () => {
        order.push('count read');
        return 3;
      }
    );
    /* RED WHEN: a new vault's record is good for no removal, so its deposits are refused in a company that ever removed a signer. */
    expect(openNonceSecrets((await doors.records('nonce-secret').get(VAULT))!, VAULT, ADA).removals).toBe(3);
    /* RED WHEN: the count is read after the readers, so a removal between the two reads is missed. */
    expect(order).toEqual(['count read', 'readers checked']);
  });

  it("A CARRY FINDS THE SECRET IT MUST CARRY IN THIS SIGNER'S OWN COPY ON THE CHAIN WHEN THE COMPANY'S RECORDS HOLD NONE, AND STOPS WHEN THEY CANNOT BE READ", async () => {
    const EARLIER = '4d'.repeat(32);
    const doors = await filedAlready();
    const filed = await recordSecretsOf(doors, VAULT);
    const service = serviceFrom([view({ heldByCommittee: true, state: 'AAAA', notes: [], everCreated: [] })], []);
    const unreadable: SealedPoolStore = {
      get: async () => {
        throw new Error('the records route is down');
      },
      put: async () => undefined,
      versions: async () => []
    };
    const unread = { ...doors, records: () => unreadable };
    const none = { ...doors, records: () => new MemorySealedPoolStore() };
    const withCopy = (d: Omit<typeof doors, 'records'> & Pick<CreateVaultDoors, 'records'>): CreateVaultDoors => ({
      ...pacing,
      ...walletReadsTheVault,
      ...d,
      service,
      indexer: indexerOf(service),
      builder: {
        ...unansweredWorker([]),
        vaultOnChain: readOnTheDevice,
        ownChainCopy: async (i) =>
          i.of === 'copies-written'
            ? {
                commitment: EARLIER_COMMITMENT,
                parts: sealSecretCopy({
                  vault: VAULT,
                  secret: EARLIER,
                  reader: i.reader,
                  sealingKey: ADA.sealingKey
                }).map(toHex)
              }
            : { commitment: NOW_COMMITMENT, parts: null }
      }
    });
    /* RED WHEN: the secret a carry must carry is looked for only in the company's records. */
    expect(await heldSecretsOf(withCopy(doors), VAULT)).toEqual([...filed, EARLIER]);
    expect(await heldSecretsOf(withCopy(none), VAULT)).toEqual([EARLIER]);
    /* RED WHEN: a records read that fails is taken as the records holding no secret. */
    await expect(heldSecretsOf(withCopy(unread), VAULT)).rejects.toThrow(/the records route is down/u);
  });
});
