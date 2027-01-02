/** What a service holding its database, settings and fee key can build against a company: every call, tried with that alone, is refused by contract or ledger. */
/*
 * A call made up without running its circuit has no proof. A node would refuse it, but the installed ledger package
 * does not check proofs.
 */
import * as L from '@midnightntwrk/ledger-v9';
import { fromHex, toHex } from 'vaults-core/core/crypto.js';
import { type ACCOUNT_CIRCUIT_TABLE } from 'vaults-core/midnight/deferral.js';
import { NO_LEG } from 'vaults-core/midnight/spending-policy-record.js';
import { describe, expect, it } from 'vitest';

import { pureCircuits as P, VaultChange } from '../managed/contract/index.js';
import { type ImpureCircuits as VaultCalls, pureCircuits as V } from '../managed-vault/contract/index.js';
import { type AccountPrivateState } from '../src/witnesses.js';
import { CommitteeChain } from './a-chain-holding-contracts-under-a-committee.js';
import { BLINDING, placesOf, SECRET, TERMS } from './a-grant-for-a-helper.js';
import { type VaultPrivate } from './a-vault-spending-one-note.js';
import {
  A,
  ACCOUNT_KEYS_ON_DISK,
  ALICE,
  B,
  bytes,
  CLOSES,
  copyFor,
  NOW,
  OPENS,
  secretOf,
  TOKEN_BYTES,
  treeOf,
  World,
  ZERO
} from './a-vault-with-its-account.js';
import { change, leafOfDevice, payoutTreeOf, privateStateFor, sumArgsOf } from './simulator.js';

/* Keys the service can make for itself. No seat of a company's is among them, and its rows keep each secret sealed. */
const ITS_OWN = privateStateFor(999, 1);

/** A company of two signers at two approvals, its vault started and holding money, one run and one change approved. */
const aCompany = async () => {
  const w = await World.make([A, B], 2n);
  w.sim.withPlugins();
  await w.setSecret(w.priv.secret);
  await w.deposit({ color: TOKEN_BYTES, value: 1_000n }, 77n);
  const details = V.payoutDetails(ALICE, TOKEN_BYTES, 250n, bytes(0x40));
  const run = await w.approved([{ details: toHex(details), nonce: toHex(bytes(0xc1)) }], [250n], 71);
  const c = change(0n, 72);
  const payload = P.setThresholdPayload(1n);
  await w.sim.as(w.sim.applying(A, c)).propose(payload);
  const approvedChange = w.sim.proposalId(payload, c.salt);
  await w.sim.as(B).approve(approvedChange);
  const open = change(0n, 73);
  await w.sim.as(w.sim.applying(A, open)).propose(payload);
  return { w, run, approvedChange, c, open: w.sim.proposalId(payload, open.salt) };
};
type Company = Awaited<ReturnType<typeof aCompany>>;

/** What the chain holds of a company's signers and money, as one text. */
const held = ({ w }: Company): string => {
  const at = w.sim.ledger;
  return JSON.stringify(
    [
      [...at.signerLeaves].map(toHex).sort(),
      at.threshold,
      [...at.vaults].map(toHex).sort(),
      [...at.movements].map(toHex).sort(),
      [...at.vaultChanges].map(toHex).sort(),
      w.notes(),
      toHex(w.ledger.nonceCommitment),
      w.ledger.retired
    ],
    (_k, v: unknown) => (typeof v === 'bigint' ? String(v) : v)
  );
};
const saidBy = async (act: () => Promise<unknown>): Promise<string> => {
  try {
    await act();
    return 'IT WENT THROUGH';
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
};

const soon = () => new Date(Date.now() + 600_000);

/* The run as the chain shows it, its salt and its payees guessed: they are kept sealed. */
const guessedTree = payoutTreeOf([{ details: toHex(bytes(1)), nonce: toHex(bytes(2)) }], [250n], TOKEN_BYTES);
const guessedRun = ({ w, run }: Company) => ({
  proposal: run.id,
  vault: w.self,
  root: fromHex(guessedTree.root),
  payees: 1n,
  from: OPENS,
  until: CLOSES,
  salt: ZERO,
  details: bytes(1),
  nonce: bytes(2),
  ...sumArgsOf(guessedTree, 0)
});

/** Each account call as the service makes it, with the refusal it meets; `null` is a call that moves nothing. */
type Attempt = [says: RegExp | null, act: (on: Company, service: AccountPrivateState) => Promise<unknown>];
const ITS_LEAF = leafOfDevice(ITS_OWN);
const TOMORROW = BigInt(NOW + 86_400);
const NOT_A_SIGNER = /not a signer on this account/;
const NOT_ITS_VAULT = /that contract is not a vault this company holds/;
const ON_THE_ACCOUNT: Record<keyof typeof ACCOUNT_CIRCUIT_TABLE, Attempt> = {
  adopt: [NOT_A_SIGNER, ({ w, approvedChange }) => w.sim.adopt(bytes(9), approvedChange)],
  anchor: [NOT_A_SIGNER, ({ w }) => w.sim.anchor(w.sim.anchorHead() ?? ZERO, bytes(9))],
  approve: [NOT_A_SIGNER, ({ w, open }) => w.sim.approve(open)],
  approveVaultChange: [
    NOT_ITS_VAULT,
    (on) => on.w.sim.approveVaultChange({ ...guessedRun(on), caller: bytes(9), payingVault: bytes(9) })
  ],
  cancel: [NOT_A_SIGNER, ({ w, run }) => w.sim.cancel(run.id)],
  clearRun: [
    /that is not this run, or you were not given it/,
    (on) => on.w.sim.clearRun({ ...guessedRun(on), top: 0n, total: 250n, period: 0n, fresh: ZERO })
  ],
  closeDeadProposal: [/this run can still be paid/, ({ w, run }) => w.sim.closeDeadProposal(run.id)],
  grantHelper: [
    NOT_A_SIGNER,
    ({ w, approvedChange }) => w.sim.grantHelper({ ...TERMS, vault: w.self }, BLINDING, TOMORROW, approvedChange)
  ],
  holdRun: [NOT_A_SIGNER, ({ w, run }) => w.sim.holdRun(run.id)],
  liftBrake: [NOT_A_SIGNER, ({ w }) => w.sim.liftBrake()],
  propose: [NOT_A_SIGNER, ({ w }) => w.sim.propose(P.setThresholdPayload(1n))],
  proposeCompanyChange: [NOT_A_SIGNER, ({ w }) => w.sim.proposeCompanyChange(P.setThresholdPayload(1n))],
  pullBrake: [NOT_A_SIGNER, ({ w }) => w.sim.pullBrake(w.self, BigInt(NOW + 3_600))],
  raiseRunByGrant: [
    /does not hold that grant's helper key/,
    ({ w }) =>
      w.sim.raiseRunByGrant(
        { ...TERMS, vault: w.self },
        BLINDING,
        SECRET,
        3n,
        w.sim.removals(),
        placesOf([]),
        { opensAt: BigInt(NOW + 7_200), closesAt: BigInt(NOW + 10_800) },
        BigInt(NOW + 3_600),
        0n,
        NO_LEG()
      )
  ],
  recordBatchFromVault: [
    NOT_ITS_VAULT,
    (on) => {
      const r = guessedRun(on);
      const terms = {
        proposal: r.proposal,
        runVault: r.vault,
        root: r.root,
        payees: 1n,
        opensAt: OPENS,
        closesAt: CLOSES,
        required: 0n,
        salt: ZERO
      };
      const slot = { live: true, details: r.details, nonce: r.nonce, amount: 250n };
      const none = { live: false, details: ZERO, nonce: ZERO, amount: 0n };
      return on.w.sim.recordBatchFromVault(terms, bytes(9), [slot, none, none, none], r.asset, r.path);
    }
  ],
  recordPaymentFromVault: [
    NOT_ITS_VAULT,
    (on) =>
      on.w.sim.recordPaymentFromVault({ ...guessedRun(on), amount: 250n, caller: bytes(9), payingVault: bytes(9) })
  ],
  recoverAnchor: [
    NOT_A_SIGNER,
    ({ w, approvedChange }) => w.sim.recoverAnchor(w.sim.anchorHead() ?? ZERO, bytes(9), ZERO, TOMORROW, approvedChange)
  ],
  releaseHold: [NOT_A_SIGNER, ({ w, run }) => w.sim.releaseHold(run.id)],
  removalCount: [null, ({ w }) => w.sim.removalCount()],
  removeSignerAndSetThreshold: [
    NOT_A_SIGNER,
    ({ w, approvedChange }) => w.sim.removeSignerAndSetThreshold(leafOfDevice(B), 1n, approvedChange)
  ],
  reseatSigner: [
    NOT_A_SIGNER,
    ({ w, approvedChange }) => w.sim.reseatSigner(leafOfDevice(A), ITS_LEAF, approvedChange)
  ],
  revokeGrant: [NOT_A_SIGNER, ({ w }) => w.sim.revokeGrant(bytes(9))],
  rotateCompanyKeys: [NOT_A_SIGNER, ({ w, approvedChange }) => w.sim.rotateCompanyKeys(bytes(9), approvedChange)],
  sealToSeat: [NOT_A_SIGNER, ({ w }) => w.sim.sealToSeat({})],
  seatInvited: [
    /does not invite this wallet with these rights/,
    ({ w, approvedChange }, service) =>
      w.sim.seatInvited(approvedChange, { ...service, invite: { coinSecretKey: bytes(3), addressSalt: bytes(4) } })
  ],
  setBrake: [NOT_A_SIGNER, ({ w, approvedChange }) => w.sim.setBrake(0n, approvedChange)],
  setPolicy: [NOT_A_SIGNER, ({ w, approvedChange }) => w.sim.setPolicy(w.self, bytes(9), approvedChange)],
  setPolicyBar: [NOT_A_SIGNER, ({ w, approvedChange }) => w.sim.setPolicyBar(1n, approvedChange)],
  setThreshold: [NOT_A_SIGNER, ({ w, approvedChange }) => w.sim.setThreshold(1n, approvedChange)],
  setVaultThreshold: [NOT_A_SIGNER, ({ w, approvedChange }) => w.sim.setVaultThreshold(w.self, 1n, approvedChange)],
  vaultGovernance: [
    /only that vault can make this call to the account/,
    ({ w, approvedChange }) => w.sim.vaultGovernance(approvedChange, w.self, VaultChange.retire, ZERO, ZERO, bytes(9))
  ]
};

/* The vault's device as the service would play it: a note of the right token and size, and a secret it made up. */
const GUESSED: Required<VaultPrivate> = {
  coin: { nonce: bytes(5), color: TOKEN_BYTES, value: 1_000n, mt_index: 0n },
  secret: bytes(6)
};
const asTheVaultTakesIt = (on: Company) => {
  const r = guessedRun(on);
  const terms = {
    proposal: r.proposal,
    runVault: r.vault,
    root: r.root,
    payees: r.payees,
    opensAt: OPENS,
    closesAt: CLOSES,
    required: 0n,
    salt: r.salt
  };
  return { terms, nonce: r.nonce, asset: r.asset, path: r.path };
};
const NO_NOTE = { nonce: ZERO, color: TOKEN_BYTES, value: 0n, mt_index: 0n };
const NOBODY = { live: false, recipient: ZERO, amount: 0n, blinding: ZERO, nonce: ZERO };
const WITHOUT_ITS_SECRET = /that is not this vault/;
/** Each vault call the same way; `null` is money put in, which is the service's own and never leaves the company. */
const ON_A_VAULT: Record<
  keyof VaultCalls<VaultPrivate>,
  [says: RegExp | null, act: (on: Company) => Promise<unknown>]
> = {
  deposit: [null, ({ w }) => w.deposit({ color: TOKEN_BYTES, value: 1n }, 78n)],
  depositUnshielded: [null, ({ w }) => w.call('depositUnshielded', TOKEN_BYTES, 1n)],
  payout: [
    WITHOUT_ITS_SECRET,
    (on) => on.w.call('payout', asTheVaultTakesIt(on), ITS_LEAF, TOKEN_BYTES, 250n, ZERO, [NO_NOTE])
  ],
  batchPayout: [
    WITHOUT_ITS_SECRET,
    (on) => {
      const { terms, path } = asTheVaultTakesIt(on);
      const place = { live: true, recipient: ITS_LEAF, amount: 250n, blinding: ZERO, nonce: bytes(2) };
      return on.w.call(
        'batchPayout',
        { terms, path },
        TOKEN_BYTES,
        [place, NOBODY, NOBODY, NOBODY],
        [GUESSED.coin, NO_NOTE, NO_NOTE]
      );
    }
  ],
  mergeNotes: [
    WITHOUT_ITS_SECRET,
    ({ w }) => w.call('mergeNotes', TOKEN_BYTES, [GUESSED.coin, GUESSED.coin, NO_NOTE, NO_NOTE])
  ],
  payoutUnshielded: [
    /not this run/,
    (on) => on.w.call('payoutUnshielded', asTheVaultTakesIt(on), ITS_LEAF, TOKEN_BYTES, 250n, ZERO)
  ],
  splitNote: [WITHOUT_ITS_SECRET, (on) => on.w.call('splitNote', asTheVaultTakesIt(on), TOKEN_BYTES, 250n)],
  setNonceSecret: [
    /that is not this run/,
    (on) => {
      const secret = secretOf(0x66);
      const next = V.secretCommitmentOf(on.w.self, secret);
      const tree = treeOf(next, [copyFor(7)]);
      return on.w.call(
        'setNonceSecret',
        asTheVaultTakesIt(on),
        on.w.ledger.nonceCommitment,
        next,
        tree.root,
        tree.count,
        tree.edge,
        secret,
        GUESSED.secret
      );
    }
  ],
  writeSecretCopy: [
    /that sealed copy is no/,
    ({ w }) => {
      const mine = copyFor(7);
      const tree = treeOf(w.ledger.nonceCommitment, [mine]);
      return w.call('writeSecretCopy', w.ledger.nonceCommitment, mine.reader, mine.parts, tree.paths[0]!);
    }
  ],
  retire: [/that proposal does not/, ({ w, approvedChange }) => w.call('retire', approvedChange, ZERO)],
  setConverter: [
    /that proposal does not/,
    ({ w, approvedChange }) => w.call('setConverter', approvedChange, { bytes: bytes(9) }, ZERO)
  ]
};

describe.skipIf(!ACCOUNT_KEYS_ON_DISK)(
  'with what our service holds, against a company two signers hold [needs contracts/managed/keys; `npm run compact` builds them]',
  () => {
    it.each(Object.entries(ON_THE_ACCOUNT))(
      "the account's %s moves no money and no signer",
      async (name, [says, act]) => {
        const on = await aCompany();
        const { sim } = on.w;
        if (name === 'liftBrake' || name === 'setBrake') await sim.as(A).pullBrake(on.w.self, BigInt(NOW + 3_600));
        if (name === 'releaseHold') await sim.as(A).holdRun(on.run.id);
        const before = held(on);
        /* Its own keys, claiming the place in the signers' tree the chain shows for the first of them. */
        const service = sim.dishonest(ITS_OWN, { ...sim.pathFor(A), leaf: ITS_LEAF });
        sim.as(service);
        /* RED WHEN: a call that moves money or changes a signer goes through for somebody who holds no signer's secret. */
        expect(await saidBy(() => act(on, service))).toMatch(says ?? /^IT WENT THROUGH$/);
        expect(held(on)).toBe(before);
      }
    );

    it.each(Object.entries(ON_A_VAULT))("a vault's %s takes nothing out of it", async (_name, [says, act]) => {
      const on = await aCompany();
      const before = held(on);
      const notes = on.w.notes();
      on.w.priv = GUESSED;
      on.w.sim.as(ITS_OWN);
      /* RED WHEN: a vault pays, splits, merges, retires or takes a new secret for somebody who holds none of its own. */
      expect(await saidBy(() => act(on))).toMatch(says ?? /^IT WENT THROUGH$/);
      if (says === null) expect(on.w.notes()).toEqual(expect.arrayContaining(notes));
      else expect(held(on)).toBe(before);
    });

    it('and the same company takes the same change and the same payment from its signers', async () => {
      /* RED WHEN: the company above refuses everybody, so its refusals say nothing of the service. */
      const { w, run, approvedChange, c } = await aCompany();
      await w.call('payout', run.runOf(0), ALICE, TOKEN_BYTES, 250n, bytes(0x40), [NO_NOTE]);
      await w.sim.as(w.sim.applying(A, c)).setThreshold(1n, approvedChange);
      expect([w.sim.ledger.threshold, w.sim.ledger.movements.isEmpty()]).toEqual([1n, false]);
    });
  }
);

describe("a change of a contract's rules, with what our service holds", () => {
  const key = (n: number) => L.signingKeyFromBip340(new Uint8Array(32).fill(n));
  const admins = [key(1), key(2)];
  const itsOwn = key(9);
  const holding = (keys: L.SigningKey[]) => keys.map((k) => L.signatureVerifyingKey(k));
  const installing = (address: string, keys: L.SigningKey[], counter = 0n) =>
    new L.MaintenanceUpdate(
      address,
      [new L.ReplaceAuthority(new L.ContractMaintenanceAuthority(holding(keys), 1, counter + 1n))],
      counter
    );
  const sent = (update: L.MaintenanceUpdate) =>
    L.Transaction.fromParts(
      'undeployed',
      undefined,
      undefined,
      L.Intent.new(soon()).addMaintenanceUpdate(update)
    ).bind();

  it('is refused unsigned, signed by any key it can make, and with signatures kept for another change', () => {
    const chain = new CommitteeChain();
    const address = chain.deploy(holding(admins), 2);
    const taken = installing(address, [itsOwn]);
    const agreed = installing(address, [key(3)]);
    const kept = admins.map((k) => L.signData(k, agreed.dataToSign));
    const mine = L.signData(itsOwn, taken.dataToSign);
    /* RED WHEN: a contract's rules change without the super admins who hold it. */
    for (const attempt of [
      taken,
      taken.addSignature(0n, mine),
      taken.addSignature(0n, mine).addSignature(1n, mine),
      taken.addSignature(0n, kept[0]!).addSignature(1n, kept[1]!),
      agreed.addSignature(0n, kept[0]!)
    ])
      expect(chain.attempt(sent(attempt)).ok).toBe(false);
    /* What it can do with the signatures it keeps: send the change they agreed, once enough of them have signed it. */
    expect(chain.attempt(sent(agreed.addSignature(0n, kept[0]!).addSignature(1n, kept[1]!)))).toMatchObject({
      ok: true
    });
    expect(chain.contract(address).maintenanceAuthority.committee).toEqual(holding([key(3)]));
  });

  it('is taken from a key a contract is still held by alone, which is why the service holds none', () => {
    const chain = new CommitteeChain();
    const address = chain.deploy(holding([key(7)]), 1);
    const taken = installing(address, [itsOwn]);
    /* RED WHEN: this is no longer so, and a key file beside the service would no longer be a danger. */
    expect(chain.attempt(sent(taken.addSignature(0n, L.signData(key(7), taken.dataToSign)))).ok).toBe(true);
  });
});

describe('what the fee key can spend', () => {
  const GIVEN = 5_000_000n;
  const secret = (n: number) => L.signingKeyFromBip340(new Uint8Array(32).fill(n));
  /* Bound, as a node takes it: the ledger checks no owner's signature before that. */
  const paidOut = (from: L.Utxo, claimed: L.SignatureVerifyingKey, by: L.SigningKey, to: string) => {
    const intent = L.Intent.new(soon());
    const input = {
      value: from.value,
      owner: claimed,
      type: from.type,
      intentHash: from.intentHash,
      outputNo: from.outputNo
    };
    const offer = L.UnshieldedOffer.new([input], [{ value: from.value, owner: to, type: from.type }], []);
    intent.guaranteedUnshieldedOffer = offer;
    intent.guaranteedUnshieldedOffer = offer.addSignatures([
      new L.SignatureEnabled(L.signData(by, intent.signatureData(1)))
    ]);
    return L.Transaction.fromParts('undeployed', undefined, undefined, intent).bind();
  };

  it("is its own NIGHT, and nobody else's", () => {
    const chain = new CommitteeChain();
    const [ours, theirs] = [secret(9), secret(1)];
    const [ourKey, theirKey] = [L.signatureVerifyingKey(ours), L.signatureVerifyingKey(theirs)];
    const [us, them] = [L.addressFromKey(ourKey), L.addressFromKey(theirKey)];
    /* Each is given NIGHT and claims it, as a wallet first comes to hold any. */
    for (const [owner, mine] of [
      [us, ours],
      [them, theirs]
    ] as const) {
      chain.state = chain.state.testingDistributeNight(owner, GIVEN, new Date());
      const owned = L.signatureVerifyingKey(mine);
      const unsigned = L.ClaimRewardsTransaction.new('undeployed', GIVEN, owned, L.sampleIntentHash(), 'Reward');
      const signed = unsigned.addSignature(L.signData(mine, unsigned.dataToSign));
      expect(chain.attempt(L.Transaction.fromRewards(signed))).toMatchObject({ ok: true });
    }
    const coinOf = (owner: string) => [...chain.state.utxo.utxos].find((u) => u.owner === owner)!;
    /* RED WHEN: NIGHT leaves a wallet without its owner's signature. */
    expect(chain.attempt(paidOut(coinOf(them), theirKey, ours, us)).ok).toBe(false);
    expect(chain.attempt(paidOut(coinOf(them), ourKey, ours, us)).ok).toBe(false);
    expect(chain.attempt(paidOut(coinOf(us), ourKey, ours, them))).toMatchObject({ ok: true });
  });
});
