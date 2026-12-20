/* A company's account created from its founding signer's browser, held by their own committee key from its first
 * transaction: the device builds, the wallet reads and signs, and a ledger in memory checks every signature. */
import * as L from '@midnightntwrk/ledger-v9';
import { TEST_MNEMONIC } from '@midnightntwrk/testkit-js';
import { identityFromWords } from 'midnight-identity';
import { committeeKeyFor } from 'midnight-identity/profile/committee-key';
import { creationShown } from 'midnight-identity/profile/creation-sign';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { labelReader } from '../../apps/wallet/src/chain/company-label-on-chain.js';
import {
  buildAccountDeploy,
  creationCarriedAgain,
  finishedCreation
} from '../../packages/web-shared/src/vault-builder.js';
import { toHex } from '../../src/core/crypto.js';
import {
  CREATION_STEPS,
  DEPLOYED_CIRCUITS,
  LATER_STEP_CIRCUITS,
  PER_TRANSACTION_CEILING
} from '../../src/midnight/deferral.js';
import { companyLabelFrom } from '../../src/testing/branded-ids.js';
import {
  accountBuilderDeps,
  accountKeyFile as keyFile,
  anAccountBornHeld,
  creationAskOf,
  digest,
  thisBuilds
} from './an-account-born-held.js';
import { provingKeysHere } from './keys-on-disk.js';
import { FIRST_PAY_KEY_COMMITMENT } from './simulator.js';

const NET = 'undeployed';
const NOW = new Date();
const seconds = BigInt(Math.floor(NOW.getTime() / 1000));
const LABEL = companyLabelFrom(`co_${'5a'.repeat(32)}`);
const LEAF = '7c'.repeat(32);
const ON_DISK = provingKeysHere(['account']);

const strictness = () => {
  const s = new L.WellFormedStrictness();
  s.enforceBalancing = false;
  s.verifyNativeProofs = false;
  s.verifyContractProofs = false;
  s.enforceLimits = true;
  s.verifySignatures = true;
  return s;
};
const blockContext = {
  secondsSinceEpoch: seconds,
  secondsSinceEpochErr: 30,
  parentBlockHash: '00'.repeat(32),
  lastBlockTime: seconds - 6n
};
const b64 = (b: Uint8Array) => Buffer.from(b).toString('base64');

const founder = identityFromWords(TEST_MNEMONIC);
const foundingKey = committeeKeyFor(founder, LABEL);
const START = { payKeyCommitment: toHex(FIRST_PAY_KEY_COMMITMENT) };
const deps = () => accountBuilderDeps(NET);
const askOf = (deploy: Uint8Array, address: string, over: Record<string, unknown> = {}) =>
  creationAskOf(LABEL, deploy, address, NOW.getTime(), over);

describe.skipIf(!ON_DISK)('A COMPANY BORN HELD [needs contracts/managed/keys; `npm run compact` builds them]', () => {
  const create = () =>
    anAccountBornHeld({ network: NET, founder, label: LABEL, foundingLeaf: LEAF, now: NOW.getTime() });
  const apply = (state: L.LedgerState, bytes: Uint8Array) => {
    const tx = L.Transaction.deserialize('signature', 'proof', 'pre-binding', bytes).bind();
    const [next, result] = state.apply(
      tx.wellFormed(state, strictness(), NOW),
      new L.TransactionContext(state, blockContext)
    );
    return { next, result };
  };

  it("THE LEDGER TAKES THE DEPLOY HELD BY THE FOUNDING SIGNER'S OWN KEY, AND THE INSERT THAT KEY ALONE SIGNED", async () => {
    const { deploy, answer, inserts } = await create();
    /* The wallet worked the address out from the deploy, and it is the one the device computed. */
    expect(answer.account).toBe(deploy.address);
    let ledger = L.LedgerState.blank(NET);
    const first = apply(ledger, deploy.proven);
    expect(first.result.type).toBe('success');
    ledger = first.next;
    const held = ledger.index(deploy.address)!.maintenanceAuthority;
    /* RED WHEN the deploy is held by anything but the founding signer's committee key, at 1, never changed. */
    expect([[...held.committee].map((k) => k.value), held.threshold, held.counter]).toEqual([
      [foundingKey.value],
      1,
      0n
    ]);
    for (const insert of inserts) {
      const step = apply(ledger, insert.proven);
      expect(step.result.type).toBe('success');
      ledger = step.next;
    }
    const done = ledger.index(deploy.address)!;
    /* RED WHEN the later steps insert less than the rest of the account, or a key other than this build's. */
    expect([...done.operations()].map(String).sort()).toEqual([...DEPLOYED_CIRCUITS].sort());
    for (const c of DEPLOYED_CIRCUITS)
      expect(Buffer.from(done.operation(c)!.verifierKey)).toEqual(Buffer.from(keyFile(c)));
    expect([[...done.maintenanceAuthority.committee].map((k) => k.value), done.maintenanceAuthority.counter]).toEqual([
      [foundingKey.value],
      2n
    ]);
    /* Each step fits one transaction, and what each writes is printed beside the result. */
    expect(deploy.bytesWritten).toBeLessThan(PER_TRANSACTION_CEILING);
    for (const insert of inserts) expect(insert.bytesWritten).toBeLessThan(PER_TRANSACTION_CEILING);
    console.log(
      `  MEASURED: deploy ${deploy.proven.length} bytes, ${deploy.bytesWritten} written; signed inserts ${inserts.map((i) => `${i.proven.length} bytes, ${i.bytesWritten} written`).join('; ')}; ceiling ${PER_TRANSACTION_CEILING}`
    );
  });

  it('AN INSERT SIGNED BY ANY OTHER KEY, OR FOR ANOTHER ACCOUNT, IS REFUSED BY THE LEDGER', async () => {
    const { deploy, answer } = await create();
    const ledger = apply(L.LedgerState.blank(NET), deploy.proven).next;
    const keys = new Map(CREATION_STEPS[1].map((c) => [c, keyFile(c)] as [string, Uint8Array]));
    const stranger = L.signData(L.sampleSigningKey(), new Uint8Array([1]));
    const forged = await finishedCreation(deps(), { account: deploy.address, step: 1, keys, signature: stranger });
    /* RED WHEN a signature that is not the founding signer's lets the second step land. */
    expect(() => apply(ledger, forged.proven)).toThrow();
    const another = await buildAccountDeploy(deps(), { foundingLeaf: LEAF, label: LABEL, ...START, foundingKey });
    const ledger2 = apply(ledger, another.proven).next;
    const misdirected = await finishedCreation(deps(), {
      account: another.address,
      step: 1,
      keys,
      signature: answer.signatures[0]!
    });
    /* The signature covers the address: the same press does not finish a second account. */
    expect(() => apply(ledger2, misdirected.proven)).toThrow();
  });

  it("THE FOUNDING SIGNER'S WALLET REFUSES A DEPLOY IT DID NOT DRAW, IS NOT HELD BY ITS KEY, OR RUNS ANOTHER BUILD'S CIRCUITS", async () => {
    const d = deps();
    const good = await buildAccountDeploy(d, { foundingLeaf: LEAF, label: LABEL, ...START, foundingKey });
    const labelIn = await labelReader();
    const shown = creationShown(L, founder, askOf(good.proven, good.address), thisBuilds(), digest, labelIn);
    expect(shown).toMatchObject({ account: good.address, mine: foundingKey });
    const refused = (bytes: Uint8Array, address: string, over: Record<string, unknown> = {}, build = thisBuilds()) => {
      try {
        creationShown(L, founder, askOf(bytes, address, over), build, digest, labelIn);
        return null;
      } catch (e) {
        if (!(e instanceof Error)) throw e;
        return e.message;
      }
    };
    /* RED WHEN the address the page names is taken rather than worked out from the deploy. */
    expect(refused(good.proven, 'ee'.repeat(32))).toMatch(/names an account the deploy it sent does not create/);
    /* RED WHEN a deploy held by another key is signed for. */
    const theirs = await buildAccountDeploy(d, {
      foundingLeaf: LEAF,
      label: LABEL,
      ...START,
      foundingKey: L.signatureVerifyingKey(L.sampleSigningKey())
    });
    expect(refused(theirs.proven, theirs.address)).toMatch(/not held by your own key/);
    /* RED WHEN a deploy carrying another label is signed for. */
    const other = `co_${'6b'.repeat(32)}`;
    const elsewhere = await buildAccountDeploy(d, { foundingLeaf: LEAF, label: other, ...START, foundingKey });
    expect(refused(elsewhere.proven, elsewhere.address)).toMatch(/not held by your own key|does not carry the label/);
    /* RED WHEN a first-step circuit that is not this build's is signed for. */
    const swappedFirst = {
      ...thisBuilds(),
      first: new Map(
        [...thisBuilds().first].map(([c, h]) => [c, c === 'approve' ? new Uint8Array(32) : h] as [string, Uint8Array])
      )
    };
    expect(refused(good.proven, good.address, {}, swappedFirst)).toMatch(
      /circuits the deploy runs are not this build's/
    );
    /* RED WHEN a key the page asks to insert is not this build's. */
    const drained = LATER_STEP_CIRCUITS.map((c) => ({
      circuit: c,
      key: b64(c === 'recordPaymentFromVault' ? keyFile('approve') : keyFile(c))
    }));
    expect(refused(good.proven, good.address, { insert: drained })).toMatch(
      /keys the page asks to add are not this build's/
    );
    /* RED WHEN a key is left out, or one more is added: every key this build's, so only the set itself can refuse. */
    const honest = LATER_STEP_CIRCUITS.map((c) => ({ circuit: c, key: b64(keyFile(c)) }));
    expect(refused(good.proven, good.address, { insert: honest.slice(1) })).toMatch(
      /keys the page asks to add are not this build's/
    );
    expect(
      refused(good.proven, good.address, { insert: [...honest, { circuit: 'adopt', key: b64(keyFile('adopt')) }] })
    ).toMatch(/keys the page asks to add are not this build's/);
  });
});

/* A creation sent after its time to live is carried again with the same signature (`creationCarriedAgain`), against
 * the ledger's own time-to-live checks: the fault a node answers with `Custom error: 228`. */
class Chain {
  state = L.LedgerState.blank(NET);
  apply(bytes: Uint8Array): void {
    const now = new Date(Date.now());
    const t = BigInt(Math.floor(now.getTime() / 1000));
    const tx = L.Transaction.deserialize('signature', 'proof', 'pre-binding', bytes).bind();
    const [next, r] = this.state.apply(
      tx.wellFormed(this.state, strictness(), now),
      new L.TransactionContext(this.state, {
        secondsSinceEpoch: t,
        secondsSinceEpochErr: 30,
        parentBlockHash: '00'.repeat(32),
        lastBlockTime: t - 6n
      })
    );
    if (r.type !== 'success') throw new Error(`the chain refused it: ${String(r.error ?? r.type)}`);
    this.state = next;
  }
}

const diesAt = (bytes: Uint8Array): number => {
  const tx = L.Transaction.deserialize('signature', 'proof', 'pre-binding', bytes);
  const intents = [...(tx.intents?.values() ?? [])];
  expect(intents).toHaveLength(1);
  return intents[0]!.ttl.getTime();
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe.skipIf(!ON_DISK)(
  'A CREATION SENT AFTER ITS TIME TO LIVE [needs contracts/managed/keys; `npm run compact` builds them]',
  () => {
    it('IS CARRIED AGAIN: THE CHAIN REFUSES THE OLD ONE FOR ITS TIME TO LIVE AND TAKES THE NEW ONE WITH THE SAME SIGNATURE', async () => {
      const builtAt = Date.now();
      const born = await anAccountBornHeld({ network: NET, founder, label: LABEL, foundingLeaf: LEAF, now: builtAt });
      const old = { deploy: born.deploy.proven, inserts: born.inserts.map((i) => i.proven) };

      expect(diesAt(old.deploy)).toBeGreaterThanOrEqual(builtAt + 30 * 60_000 - 1_000);
      expect(diesAt(old.deploy)).toBeLessThan(builtAt + 31 * 60_000);

      const twoHoursOn = builtAt + 2 * 60 * 60_000;
      vi.spyOn(Date, 'now').mockReturnValue(twoHoursOn);

      /* RED WHEN the time to live is not checked: the old deploy would land. */
      expect(() => new Chain().apply(old.deploy)).toThrow(/TTL has expired/);

      const again = await creationCarriedAgain(deps(), old);
      expect(again.account).toBe(born.deploy.address);
      expect(again.deploy).not.toEqual(old.deploy);
      expect(diesAt(again.deploy)).toBeGreaterThan(twoHoursOn + 15 * 60_000);
      for (const insert of again.inserts) expect(diesAt(insert)).toBeGreaterThan(twoHoursOn + 15 * 60_000);

      const chain = new Chain();
      chain.apply(again.deploy);
      for (const insert of again.inserts) chain.apply(insert);
      expect(chain.state.index(again.account)).toBeTruthy();
    });
  }
);
