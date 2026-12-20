/** A vault's secret replaced on the simulated ledger by a signer who did not raise its run, through the product's own pieces. */
import { describe, expect, it } from 'vitest';

import type { CreateVaultDoors } from '../../packages/web-shared/src/vault-doors.js';
import {
  ACCOUNT,
  builder,
  pacing,
  serviceFrom,
  startDoors,
  walletReadsTheVault
} from '../../packages/web-shared/src/vault-operation.test-support.js';
import { runSecretOfTheRecord, startRecordOpened } from '../../packages/web-shared/src/vault-secret-run-record.js';
import { theSecretToSpend } from '../../packages/web-shared/src/vault-secret-to-spend.js';
import { fromHex, type Hex, toHex } from '../../src/core/crypto.js';
import { sealVaultSecretProposal, signProposalFiling } from '../../src/core/proposal-filing.js';
import type { SealedProposal } from '../../src/core/types.js';
import { openNonceSecrets, startNonceSecret } from '../../src/midnight/company-nonce-secret.js';
import { copyPathOf, pathEntriesOf } from '../../src/midnight/sealed-copies-tree.js';
import { readersCopyOnTheChain } from '../../src/midnight/secret-copies-on-the-chain.js';
import { MemorySealedPoolStore } from '../../src/midnight/vault-pool.js';
import { digestOfHex, type SecretRun, secretRunOf, startStandingOf } from '../../src/midnight/vault-start.js';
import { noFurtherNote } from '../../src/midnight/vault-step-notes.js';
import { aSeat, readerOf } from '../../src/testing/a-seat-that-opens-its-own-copy.js';
import { pureCircuits as P } from '../managed/contract/index.js';
import { pureCircuits as V } from '../managed-vault/contract/index.js';
import { A, ACCOUNT_KEYS_ON_DISK, B, C, NOW, World, ZERO } from './a-vault-with-its-account.js';
import { type Change, payoutTreeOf, removalPayloadFor, TEST_TOKEN_BYTES, vaultRunOf } from './simulator.js';

const OPENS = BigInt(NOW - 600);
const CLOSES = BigInt(NOW + 86_400);
const VIEWING: Hex = '44'.repeat(32);
const circuits = { vault: V, account: P };

/** The company key each signer's wallet releases, and each signer's seat, which only their wallet opens. */
const companyKeyOf = (n: number) => new Uint8Array(32).fill(0x40 + n);
const SEATS = [1, 2, 3].map((n) => aSeat(n));
const READERS = SEATS.map(readerOf);

/** Three signers, two approvals, and a vault the account adopted with Ada and Bo. */
const aWorld = async (): Promise<World> => {
  const w = await World.make([A, B, C], 2n, false);
  await w.sim.adoptVault(w.self, [A, B]);
  return w;
};

/** The run's change, as each device carrying it holds it: nothing moves, under the run's own salt. */
const changeOf = (run: SecretRun): Change => ({
  asset: fromHex(run.asset),
  amount: 0n,
  batch: ZERO,
  salt: fromHex(run.salt)
});

/** `by[0]` raises the run, the rest approve it; its identity on the account. */
const raised = async (w: World, run: SecretRun, by: (typeof A)[]): Promise<Uint8Array> => {
  const c = changeOf(run);
  await w.sim
    .as(w.sim.applying(by[0]!, c))
    .proposeRun({ root: fromHex(run.root), payees: run.payees, from: OPENS, until: CLOSES, vault: w.self });
  const id = w.sim.proposalId(P.runPayload(fromHex(run.root), run.payees, OPENS, CLOSES, 0n), c.salt, w.self);
  for (const a of by.slice(1)) await w.sim.as(w.sim.applying(a, c)).approve(id);
  return id;
};

/** `by` sets the run's secret, carrying `earlier`, then writes every copy. */
const carried = async (
  w: World,
  run: SecretRun,
  id: Uint8Array,
  secret: string,
  earlier: Uint8Array,
  by: typeof A
): Promise<void> => {
  w.sim.as(w.sim.applying(by, changeOf(run)));
  w.priv = { ...w.priv, secret: fromHex(secret) };
  const terms = {
    proposal: id,
    runVault: w.self,
    root: fromHex(run.root),
    payees: run.payees,
    opensAt: OPENS,
    closesAt: CLOSES,
    required: 0n,
    salt: fromHex(run.salt)
  };
  await w.call(
    'setNonceSecret',
    { terms, nonce: fromHex(run.nonce), asset: fromHex(run.asset), path: [...run.path] },
    fromHex(run.previous),
    fromHex(run.commitment),
    digestOfHex(run.copiesRoot),
    run.count,
    pathEntriesOf(run.edge),
    fromHex(secret),
    earlier
  );
  for (const copy of run.copies) {
    const parts = copy.parts.map((p) => fromHex(p));
    const leaf = V.copyLeafOf(fromHex(run.commitment), fromHex(copy.reader), parts);
    await w.call('writeSecretCopy', fromHex(run.commitment), fromHex(copy.reader), parts, copyPathOf(leaf, copy.path));
  }
};

/** Where the vault's start stands for `run`, as a device holding `earlier` reads the two contracts. */
const standing = (w: World, run: SecretRun, earlier?: readonly string[]) =>
  startStandingOf(circuits, {
    vault: toHex(w.self),
    account: w.sim.ledger,
    vaultLedger: w.ledger,
    run,
    now: BigInt(NOW),
    ...(earlier === undefined ? {} : { earlier })
  }).secret!;

/** Ada's record of a run, sealed under the company's key as her device files it: a stand-in filing, its identity the run's. */
const recordOf = (run: SecretRun, id: Uint8Array): SealedProposal => {
  const f = signProposalFiling(
    'acc_1',
    {
      id: 'prp_secretRun',
      digest: toHex(P.runPayload(fromHex(run.root), run.payees, OPENS, CLOSES, 0n)),
      chainId: toHex(id),
      keyEpoch: 0,
      createdAt: new Date(NOW * 1000).toISOString(),
      sealed: sealVaultSecretProposal({
        accountId: 'acc_1',
        viewingKey: VIEWING,
        summary: "Replace the vault's secret",
        run: {
          vault: run.vault,
          root: run.root,
          payees: String(run.payees),
          opensAt: String(OPENS),
          closesAt: String(CLOSES),
          ...(/^0*$/u.test(run.previous) ? {} : { previous: run.previous }),
          copies: run.copies.map((c) => ({ reader: c.reader, parts: [...c.parts] }))
        },
        change: { asset: run.asset, amount: 0n, batchDigest: '00'.repeat(32), salt: run.salt },
        proposedBy: 'ada'
      })
    },
    '11'.repeat(32)
  );
  return { ...f, accountId: 'acc_1', status: 'open', approvalCount: 0 };
};

/** A signer's device as the run's record is opened on it: its company key, and the company's records of the vault's secret. */
const deviceOf = (n: number, filed: ReturnType<typeof startNonceSecret>, vault: string): CreateVaultDoors => {
  const store = new MemorySealedPoolStore();
  void store.put(vault, filed);
  return {
    ...pacing,
    ...walletReadsTheVault,
    ...startDoors(),
    account: ACCOUNT,
    service: serviceFrom([], []),
    builder: builder([]),
    me: {
      signerId: SEATS[n - 1]!.seat,
      wrappingSecret: '00'.repeat(32),
      companyKey: companyKeyOf(n),
      ownCopy: SEATS[n - 1]!.open
    },
    records: () => store
  };
};

describe.skipIf(!ACCOUNT_KEYS_ON_DISK)(
  "A VAULT'S SECRET IS REPLACED BY A SIGNER WHO DID NOT RAISE THE RUN [needs contracts/managed/keys; `npm run compact` builds them]",
  () => {
    it("Bo opens the new secret from his own copy in Ada's record, carries the earlier secret, sets it, and every copy is written", async () => {
      const w = await aWorld();
      const vault = toHex(w.self);
      /* The first secret, as the company's records hold it for all three, set and every copy written. */
      const filed = startNonceSecret(vault, READERS);
      const first = openNonceSecrets(filed, vault, SEATS[0]!).secrets[0]!;
      const run1 = secretRunOf(circuits, { vault: vault, secret: first, readers: READERS });
      await carried(w, run1, await raised(w, run1, [A, B]), first, ZERO, A);
      expect(toHex(w.ledger.copiesWritten)).toBe(run1.commitment);

      /* Ada makes the new secret on her device and raises its run over the commitment the vault holds now. */
      const next = `${'5a'.repeat(31)}00`;
      const run2 = secretRunOf(circuits, {
        vault: vault,
        secret: next,
        readers: READERS,
        previous: toHex(w.ledger.nonceCommitment)
      });
      expect(run2.previous).toBe(run1.commitment);
      const id = await raised(w, run2, [A, B]);

      /* Bo opens the run from Ada's record: his own copy gives the secret; nothing in the record opens for anyone else. */
      const opened = startRecordOpened(VIEWING, recordOf(run2, id))!;
      const bo = await runSecretOfTheRecord(deviceOf(2, filed, vault), vault, opened);
      if (bo === null) throw new Error("RED WHEN: the approver cannot open his own copy of the run's secret");
      expect(bo.secret).toBe(next);
      expect(bo.previous).toBe(run1.commitment);
      /* RED WHEN: the approver's run is made from anything but its own copy, the readers and the commitment the record names. */
      expect(
        secretRunOf(circuits, {
          vault: vault,
          secret: bo.secret,
          readers: bo.readers.map((seat) => READERS.find((r) => r.seat === seat)!),
          previous: bo.previous
        })
      ).toEqual(run2);

      /* The secret the vault last had every copy written for, found among the secrets Bo's records hold. */
      const s = standing(w, run2, bo.earlier);
      expect(s.earlier).toEqual({ secret: first });
      expect(s.another).toBe(false);
      expect(s.landed).toEqual([toHex(id)]);
      expect(s.run?.beforeARemoval).toBe(false);

      /* RED WHEN: the replacement is built with zero as the earlier secret, as the first secret is: the vault refuses it. */
      await expect(carried(w, run2, id, bo.secret, ZERO, B)).rejects.toThrow(
        /does not carry the last secret this vault took money under/
      );
      if (s.earlier === undefined || s.earlier === null || !('secret' in s.earlier))
        throw new Error("RED WHEN: the earlier secret is not found among the approver's records");
      await carried(w, run2, id, bo.secret, fromHex(s.earlier.secret), B);
      expect(toHex(w.ledger.nonceCommitment)).toBe(run2.commitment);
      /* RED WHEN: a copy is left unwritten, so the vault stays paused: the last copy marks the new secret written. */
      expect(toHex(w.ledger.copiesWritten)).toBe(run2.commitment);
      expect(w.ledger.earlierSecrets.member(fromHex(run2.commitment))).toBe(true);
      const after = standing(w, run2, bo.earlier);
      expect(after.set && after.started).toBe(true);
    });

    it("once the new secret is set and before the company's records hold it, Bo pays a person from the vault under it, read from his own copy on the chain", async () => {
      const w = await aWorld();
      const vault = toHex(w.self);
      const filed = startNonceSecret(vault, READERS);
      const first = openNonceSecrets(filed, vault, SEATS[0]!).secrets[0]!;
      const run1 = secretRunOf(circuits, { vault: vault, secret: first, readers: READERS });
      await carried(w, run1, await raised(w, run1, [A, B]), first, ZERO, A);
      const next = `${'5a'.repeat(31)}00`;
      const run2 = secretRunOf(circuits, {
        vault: vault,
        secret: next,
        readers: READERS,
        previous: run1.commitment
      });
      await carried(w, run2, await raised(w, run2, [A, B]), next, fromHex(first), B);
      expect(toHex(w.ledger.copiesWritten)).toBe(run2.commitment);

      /* A note arrives under the new secret; the company's records on Bo's device still hold only the first. */
      await w.deposit({ color: TEST_TOKEN_BYTES, value: 1_000n }, 0x77n);
      /* Bo's device, its checks the vault's own over the ledger as the chain holds it now. */
      const bo = {
        ...deviceOf(2, filed, vault),
        builder: {
          secretIsTheVaults: async (i: { secret: string }) =>
            toHex(V.secretCommitmentOf(w.self, fromHex(i.secret))) === toHex(w.ledger.nonceCommitment),
          ownChainCopy: async (i: { reader: string; of: 'commitment' | 'copies-written' }) => {
            const found = readersCopyOnTheChain(w.ledger, V, {
              reader: i.reader,
              of: i.of
            });
            return {
              commitment: found.commitment,
              parts: found.parts === null ? null : found.parts.map((p) => toHex(p))
            };
          }
        }
      };
      const secret = await theSecretToSpend(bo, vault, 'the vault as Bo read it');
      /* RED WHEN: a payment takes the records' newest secret, or none, while the chain holds the new one. */
      expect(secret).toBe(next);

      /* A run paying Alice 250 from the vault, raised and approved at the bar; Bo pays it under the secret he read. */
      const alice = new Uint8Array(32).fill(0x0a);
      const blinding = new Uint8Array(32).fill(0x40);
      const tree = payoutTreeOf(
        [{ details: toHex(V.payoutDetails(alice, TEST_TOKEN_BYTES, 250n, blinding)), nonce: 'c1'.repeat(32) }],
        [250n]
      );
      const pay: Change = { asset: TEST_TOKEN_BYTES, amount: 250n, batch: ZERO, salt: new Uint8Array(32).fill(0x31) };
      await w.sim
        .as(w.sim.applying(A, pay))
        .proposeRun({ root: fromHex(tree.root), payees: tree.payees, from: OPENS, until: CLOSES, vault: w.self });
      const payId = w.sim.proposalId(
        P.runPayload(fromHex(tree.root), tree.payees, OPENS, CLOSES, 0n),
        pay.salt,
        w.self
      );
      await w.sim.as(w.sim.applying(B, pay)).approve(payId);
      w.priv = { ...w.priv, secret: fromHex(secret) };
      await w.call(
        'payout',
        vaultRunOf({
          proposal: payId,
          vault: w.self,
          tree,
          i: 0,
          opensAt: OPENS,
          closesAt: CLOSES,
          salt: pay.salt,
          nonce: 'c1'.repeat(32)
        }),
        alice,
        TEST_TOKEN_BYTES,
        250n,
        blinding,
        noFurtherNote()
      );
      /* RED WHEN: the vault does not take the payment under the secret read from the chain. */
      expect(w.ledger.payments).toBe(1n);
    });

    it('a secret run raised before a signer is removed is read as raised before the removal, so no device approves or carries it', async () => {
      const w = await aWorld();
      const vault = toHex(w.self);
      const filed = startNonceSecret(vault, READERS);
      const first = openNonceSecrets(filed, vault, SEATS[0]!).secrets[0]!;
      const run1 = secretRunOf(circuits, { vault: vault, secret: first, readers: READERS });
      await carried(w, run1, await raised(w, run1, [A, B]), first, ZERO, A);

      const run2 = secretRunOf(circuits, {
        vault: vault,
        secret: `${'6b'.repeat(31)}00`,
        readers: READERS,
        previous: run1.commitment
      });
      await raised(w, run2, [A]);
      expect(standing(w, run2).run?.beforeARemoval).toBe(false);
      /* Carol is removed after the run was raised: Ada raises it, Bo approves, Ada carries it. */
      const out: Change = { asset: ZERO, amount: 0n, batch: ZERO, salt: new Uint8Array(32).fill(0x77) };
      await w.sim.as(w.sim.applying(A, out)).propose(removalPayloadFor(w.sim.leafOf(C)));
      const outId = w.sim.proposalId(removalPayloadFor(w.sim.leafOf(C)), out.salt);
      await w.sim.as(w.sim.applying(B, out)).approve(outId);
      await w.sim.as(w.sim.applying(A, out)).removeSigner(w.sim.leafOf(C), outId);
      /* RED WHEN: the standing stops comparing the removals the account counts now with those it held at the raise. */
      expect(standing(w, run2).run?.beforeARemoval).toBe(true);
    });
  }
);
