/**
 * The leaf this product writes for a seat is the leaf `requireSigner` derives from the device's own witnesses: each
 * seat written here then acts through the compiled circuits, so a derivation that parts from the writer fails the call.
 */
import { drawCompanyLabel } from 'midnight-identity/profile/company-label';
import { fromHex, toHex } from 'vaults-core/core/crypto.js';
import { SimulatedCommitments } from 'vaults-core/core/ledger.js';
import { SimulatedLedger } from 'vaults-core/core/ledger.js';
import { type LeafScheme, storedSignerLeaf } from 'vaults-core/core/signer-leaf.js';
import { MidnightCommitments } from 'vaults-core/midnight/commitments.js';
import { describe, expect, it } from 'vitest';

import { AccountService } from '../../src/core/account-service.js';
import { freshStore } from '../../src/testing/fresh-store.js';
import { pureCircuits } from '../managed/contract/index.js';
import { scopeOfRights } from '../src/witnesses.js';
import { AccountSimulator, change, leafOfDevice, privateStateFor, ZERO_32 } from './simulator.js';

const FOUNDER = privateStateFor(1);
const INVITEE = privateStateFor(2);

const payload = (n: number) => new Uint8Array(32).fill(n);

/** The product's own leaf writer, imported, so what is seated is what the product writes and not a copy of its rule. */
const asTheProductWrites = (scheme: LeafScheme, signingSecret: string, blinding: string, scope: string) =>
  storedSignerLeaf({ signingSecret, blinding, scope }, scheme);

describe('what a signer’s public identity is', () => {
  it('SEATS THE LEAF THE PRODUCT WRITES AND THEN ACTS WITH IT, in circuit', async () => {
    /* One seat at a threshold of one, the only shape the constructor makes; the invitee is seated next by an approved
     * invitation, as a real account's later signers are. */
    const sim = await AccountSimulator.create(FOUNDER);

    /*
     * The invitee's seat, written exactly as the product writes one — from hex
     * key material, through `MidnightCommitments`, three arguments.
     */
    const leaf = asTheProductWrites(
      MidnightCommitments,
      toHex(INVITEE.secretKey),
      toHex(INVITEE.blinding),
      toHex(INVITEE.scope)
    );

    /* The chain builds the leaf from the invitee's own key, blinding and rights; it must be the one the product wrote. */
    await sim.seatWrittenLeaf(
      { signingSecret: toHex(INVITEE.secretKey), blinding: toHex(INVITEE.blinding), scope: toHex(INVITEE.scope) },
      fromHex(leaf),
      [FOUNDER],
      11
    );

    /*
     * The device acts: `propose` runs `requireSigner()`, which derives the leaf from this device's own witnesses and
     * asserts a path to it, so a derivation parted from the writer's has no path and this line throws.
     */
    sim.as(sim.applying(INVITEE, change(0n, 11)));
    await expect(sim.propose(payload(7))).resolves.toBeDefined();
  });

  it('REFUSES the leaf the writers used to make — the ed25519 public key', async () => {
    /*
     * The negative control: the ed25519 public key, taken from the roster field `signingPublicKey` through the product's
     * helper, must be refused, or the test above passes for any leaf the contract accepts.
     */
    const { signingPublicKeyOf } = await import('vaults-core/core/crypto.js');
    const oldWay = MidnightCommitments.signerLeaf(
      signingPublicKeyOf(toHex(INVITEE.secretKey)),
      toHex(INVITEE.blinding),
      toHex(INVITEE.scope)
    );

    const rightWay = asTheProductWrites(
      MidnightCommitments,
      toHex(INVITEE.secretKey),
      toHex(INVITEE.blinding),
      toHex(INVITEE.scope)
    );
    expect(oldWay).not.toBe(rightWay);

    /* The founding seat is the one leaf the chain is handed rather than builds, and it accepts any 32 bytes, so a wrong
     * derivation is silent until the device tries to act. */
    const sim = await AccountSimulator.create(INVITEE, fromHex(oldWay));

    sim.as(sim.applying(INVITEE, change(0n, 12)));
    /* The refusal is the device's own witness: its leaf is in no seat, so it holds no path to offer. */
    await expect(sim.propose(payload(8))).rejects.toThrow(/you are not a signer on this account/);
  });

  it('SEATS WHAT `AccountService.create` WROTE, THROUGH THE WRITER AND NOT THE HELPER', async () => {
    /*
     * The founding leaf is taken off the account `AccountService.create` made, seated, and acted with: the writer, not the
     * helper, is what ships, and nothing in this test recomputes the leaf.
     */
    /* The MIDNIGHT scheme, against a simulated ledger: the ledger is not what
     * is under test here — the derivation the writer chose is. */
    const accounts = new AccountService(
      await freshStore(),
      new SimulatedLedger(MidnightCommitments),
      MidnightCommitments
    );
    const created = await accounts.create(
      'Northwind',
      [{ name: 'Ada', role: 'admin' }],
      1,
      undefined,
      drawCompanyLabel()
    );

    const founder = created.account.signers[0];
    expect(founder.leafCommitment).toBeTruthy();

    /* The device that seat belongs to, as the product hands it back. */
    const mine = created.secrets[0];
    const device = {
      ...FOUNDER,
      secretKey: fromHex(mine.signingSecret),
      blinding: fromHex(mine.blinding),
      scope: fromHex(mine.scope)
    };

    const sim = await AccountSimulator.create(privateStateFor(9));
    await sim.seatWrittenLeaf(mine, fromHex(founder.leafCommitment!), [privateStateFor(9)], 13);

    sim.as(sim.applying(device, change(0n, 13)));
    await expect(sim.propose(payload(9))).resolves.toBeDefined();
  });

  it('the adapter passes the SCOPE it is given, not the one it defaults to', () => {
    /*
     * Every other caller passes the default scope, so only this case sees an adapter that ignores its `scope` argument:
     * a per-vault seat written by such an adapter is one its own device could not reproduce.
     */
    const PER_VAULT = 'a1'.repeat(32);
    const defaulted = MidnightCommitments.signerLeaf(
      toHex(pureCircuits.signerPublicKey(INVITEE.secretKey)),
      toHex(INVITEE.blinding)
    );
    const scoped = MidnightCommitments.signerLeaf(
      toHex(pureCircuits.signerPublicKey(INVITEE.secretKey)),
      toHex(INVITEE.blinding),
      PER_VAULT
    );

    expect(scoped).not.toBe(defaulted);
    /* And it is the CONTRACT's value for that scope, not merely a different
     * one — an adapter that hashed the scope itself would also differ. */
    expect(scoped).toBe(
      toHex(
        pureCircuits.signerLeaf(pureCircuits.signerPublicKey(INVITEE.secretKey), INVITEE.blinding, fromHex(PER_VAULT))
      )
    );
    /* The absent case is the sentinel and not some other value. */
    expect(defaulted).toBe(
      MidnightCommitments.signerLeaf(
        toHex(pureCircuits.signerPublicKey(INVITEE.secretKey)),
        toHex(INVITEE.blinding),
        MidnightCommitments.allVaults()
      )
    );
  });

  it('the adapter is the circuit, so nothing restates the hash in TypeScript', () => {
    /*
     * The wrapper's arguments and encoding are the circuit's: there is no second implementation of the hash in
     * TypeScript to compare against.
     */
    expect(MidnightCommitments.signerPublicKey(toHex(INVITEE.secretKey))).toBe(
      toHex(pureCircuits.signerPublicKey(INVITEE.secretKey))
    );
  });

  it('the SIMULATED scheme still does not agree with the contract, and must not', () => {
    /*
     * `SimulatedCommitments` is a deliberately different HMAC scheme; were it to agree with the contract, the simulation
     * would emit values it cannot prove.
     */
    const sk = toHex(INVITEE.secretKey);
    expect(SimulatedCommitments.signerPublicKey(sk)).not.toBe(MidnightCommitments.signerPublicKey(sk));
    expect(
      asTheProductWrites(SimulatedCommitments, sk, toHex(INVITEE.blinding), SimulatedCommitments.allVaults())
    ).not.toBe(asTheProductWrites(MidnightCommitments, sk, toHex(INVITEE.blinding), MidnightCommitments.allVaults()));
  });
});

/**
 * The deploying device is not a signer: the constructor seats the founding leaf it is handed, never one derived from the
 * deploying device's witnesses, so two different devices are handed in and only the founding one may act.
 */
describe('the deployer has no seat', () => {
  /* Two different devices. `DEPLOYING` runs the deploy; `FOUNDING` is the
   * person whose device made the leaf. They share nothing. */
  const DEPLOYING = privateStateFor(77);
  const FOUNDING = privateStateFor(78);

  it('seats the founding leaf it is given and never one derived from the deploying device', async () => {
    const sim = await AccountSimulator.create(DEPLOYING, leafOfDevice(FOUNDING));

    /* One seat, the founding signer's, read off the tree a membership proof reads rather than off a count that says nothing
     * about whose seat it is. */
    expect(sim.ledger.signerLeaves.size()).toBe(1n);
    expect(sim.ledger.signers.findPathForLeaf(leafOfDevice(FOUNDING))).toBeTruthy();
    expect(sim.ledger.signers.findPathForLeaf(leafOfDevice(DEPLOYING))).toBeFalsy();

    /* And the founding signer acts: `propose` runs `requireSigner()` over this device's own witnesses, so a seat in the tree
     * that does not answer to them fails here. */
    sim.as(sim.applying(FOUNDING, change(0n, 21)));
    await expect(sim.propose(payload(21))).resolves.toBeDefined();
  });

  it('leaves the deploying device unable to propose or to seat anybody', async () => {
    /*
     * The negative control: a deploying device with a seat could propose, approve and invite; without one it raises
     * nothing, so no invitation exists for it to take a seat by.
     */
    const sim = await AccountSimulator.create(DEPLOYING, leafOfDevice(FOUNDING));

    sim.as(sim.applying(DEPLOYING, change(0n, 22)));
    await expect(sim.propose(payload(22))).rejects.toThrow(/you are not a signer on this account/);
    /* RED WHEN the circuit takes a path offered for the deploying device's own leaf beside the founding seat's siblings. */
    const offering = sim.dishonest(sim.applying(DEPLOYING, change(0n, 22)), {
      ...sim.pathFor(FOUNDING),
      leaf: sim.leafOf(DEPLOYING)
    });
    await expect(sim.as(offering).propose(payload(22))).rejects.toThrow(/(?<!you are )not a signer on this account/);

    await expect(sim.seatInvited(ZERO_32, sim.invited(DEPLOYING, change(0n, 22)))).rejects.toThrow(
      /does not invite this wallet/i
    );
  });

  it('refuses to found an account on a leaf that may never be seated', async () => {
    /*
     * The founding leaf is a public argument, so the constructor refuses zero (what an uninitialised caller sends) and
     * `vacantSlot()` (a founding signer seated on it would read as a free slot and be replaced by the next seating).
     */
    for (const bad of [new Uint8Array(32), pureCircuits.vacantSlot()]) {
      await expect(AccountSimulator.create(DEPLOYING, bad)).rejects.toThrow(/not a usable signer leaf/);
    }
  });

  it('SEATS A LEAF THE PRODUCT WRITER PRODUCED, not one this test derived', async () => {
    /*
     * The leaf comes from the product's writer, `storedSignerLeaf(material, MidnightCommitments)` as the deploy script
     * calls it, is seated by the constructor, and is then acted with: nothing here recomputes it.
     */
    const writersLeaf = asTheProductWrites(
      MidnightCommitments,
      toHex(FOUNDING.secretKey),
      toHex(FOUNDING.blinding),
      toHex(FOUNDING.scope)
    );

    const sim = await AccountSimulator.create(DEPLOYING, fromHex(writersLeaf));

    sim.as(sim.applying(FOUNDING, change(0n, 23)));
    await expect(sim.propose(payload(23))).resolves.toBeDefined();

    /* And the deploying device still has nothing, on this path too. */
    sim.as(sim.applying(DEPLOYING, change(0n, 24)));
    await expect(sim.propose(payload(24))).rejects.toThrow(/you are not a signer on this account/);
    /* RED WHEN the circuit takes the deploying device's leaf on the writer's path. */
    const offering = sim.dishonest(sim.applying(DEPLOYING, change(0n, 24)), {
      ...sim.pathFor(FOUNDING),
      leaf: sim.leafOf(DEPLOYING)
    });
    await expect(sim.as(offering).propose(payload(24))).rejects.toThrow(/(?<!you are )not a signer on this account/);
  });

  it('still seats one signer, at a threshold of one, when founder and deployer are the same device', async () => {
    /*
     * A founding signer deploying for themselves is the factory's default and the case every other contract test relies
     * on: the constructor takes the leaf alone and sets `threshold = 1`, the only state it can produce.
     */
    const sim = await AccountSimulator.create(FOUNDING);
    expect(sim.ledger.signerLeaves.size()).toBe(1n);
    expect(sim.ledger.threshold).toBe(1n);
    expect(sim.ledger.signers.findPathForLeaf(leafOfDevice(FOUNDING))).toBeTruthy();
  });
});

/**
 * An account is founded at a threshold of one, the constructor's literal: at zero the approval gate passes with nobody
 * approving, and above the seat count nothing can ever be approved, so this block pins both at the founding.
 */
describe('an account is founded at one, and one is a rule', () => {
  const DEPLOYING = privateStateFor(81);
  const FOUNDING = privateStateFor(82);

  it('founds every account at a threshold that is not met before anybody approves', async () => {
    /*
     * One: the threshold read off the ledger, since a constructor that assigned zero would satisfy every test here that
     * never looks at `threshold`.
     */
    const sim = await AccountSimulator.create(DEPLOYING, leafOfDevice(FOUNDING));
    expect(sim.ledger.threshold).toBe(1n);

    /*
     * Two: a run raised by a seat that may raise but not approve is open at nought approvals; at a threshold of one the
     * gate refuses `setThreshold` with "not enough approvals yet", at zero it passes and a later payload check answers.
     */
    const rights = { mayRaise: true, mayApprove: false, mayHold: false, everyVault: true, vaults: [] };
    const raiser = { ...privateStateFor(32), rights, scope: scopeOfRights(rights) };
    await sim.seatSigner(raiser, [FOUNDING], 33);
    const c = change(0n, 31);
    const vault = new Uint8Array(32).fill(0xa1);
    const root = new Uint8Array(32).fill(0x31);
    await sim.as(sim.applying(raiser, c)).proposeRun({ root, payees: 1n, from: 1n, until: 2n, vault });
    const id = sim.proposalId(pureCircuits.runPayload(root, 1n, 1n, 2n, 0n), c.salt, vault);
    expect(sim.approvalsFor(id)).toBe(0n);
    await expect(sim.as(sim.applying(FOUNDING, c)).setThreshold(2n, id)).rejects.toThrow(/not enough approvals yet/);
  });

  it('founds every account with its threshold no higher than its seats', async () => {
    /*
     * A threshold above the seat count can never be met, so it could never be lowered: one seat at a bar of one holds at
     * the founding, and `setThreshold`'s ceiling keeps `signerLeaves.size() < threshold` unreachable after it.
     */
    const sim = await AccountSimulator.create(DEPLOYING, leafOfDevice(FOUNDING));
    /* The relationship first, so it is the assertion that answers: RED WHEN the constructor
     * writes a threshold above the one seat it makes. The two numbers after it pin the state. */
    expect(sim.ledger.threshold).toBeLessThanOrEqual(sim.ledger.signerLeaves.size());
    expect(sim.ledger.threshold).toBe(1n);
    expect(sim.ledger.signerLeaves.size()).toBe(1n);
  });
});
