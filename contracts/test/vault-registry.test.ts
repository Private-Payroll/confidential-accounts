/** Which vaults are a company's, and when one stops being: `adopt` is the account's alone, `retire` is raised at the vault, and a retired vault can still pay. */
import { ContractState, createConstructorContext, sampleContractAddress } from '@midnight-ntwrk/compact-runtime';
import { fromHex, toHex } from 'vaults-core/core/crypto.js';
import { type PayoutLeafInput } from 'vaults-core/midnight/payout-tree.js';
import { type AccountStartPure, adoptionRoundOf } from 'vaults-core/midnight/vault-start.js';
import { noFurtherNote } from 'vaults-core/midnight/vault-step-notes.js';
import { beforeEach, describe, expect, it } from 'vitest';

import { ledger as accountLedger, pureCircuits } from '../managed/contract/index.js';
import {
  type Contract as Vault,
  ledger as vaultLedger,
  pureCircuits as vaultCircuits
} from '../managed-vault/contract/index.js';
import {
  aDepositInto,
  newVault,
  vaultCallContext,
  type VaultPrivate,
  type VaultState
} from './a-vault-spending-one-note.js';
import { provingKeysHere } from './keys-on-disk.js';
import {
  AccountSimulator,
  type Change,
  change,
  payoutTreeOf,
  privateStateFor,
  retirePayloadOf,
  vaultRunOf
} from './simulator.js';
import { carryTheAccount, type StartCircuits, startTheVault } from './start-a-vault.js';

/* A vault's call into its account binds to the account's verifier keys, read from this build's own keys folder. */
const ACCOUNT_KEYS_ON_DISK = provingKeysHere(['account']);

const VAULT_NOW = 1_800_000_000;
const WIN_FROM = BigInt(VAULT_NOW - 3_600);
const WIN_UNTIL = BigInt(VAULT_NOW + 3_600);
const BLOCK = '0'.repeat(64);

const bytes = (n: number) => new Uint8Array(32).fill(n);

const A = privateStateFor(1);
const B = privateStateFor(2);
const C = privateStateFor(3);
const TOKEN_BYTES = bytes(0x9b);
const ALICE = bytes(0x0a);

/** A vault address that is not a deployed vault. The account never dereferences one. */
const STRANGER = bytes(0xf1);

const govChange = (seed: number): Change => change(0n, seed);
const carrying = (sim: AccountSimulator, d: ReturnType<typeof privateStateFor>, c: Change) => sim.applying(d, c);
const ledgerOf = (state: VaultState) => vaultLedger(state instanceof ContractState ? state.data : state);

describe.skipIf(!ACCOUNT_KEYS_ON_DISK)(
  'an account keeps a register of its own vaults [needs contracts/managed/keys; `npm run compact` builds them]',
  () => {
    let sim: AccountSimulator;
    let vault: Vault<VaultPrivate>;
    let vaultAddr: string;
    let vaultState: VaultState;
    let priv: VaultPrivate;

    const vaultBytes = () => Uint8Array.from(Buffer.from(vaultAddr, 'hex'));
    const ctx = (circuit: string) => vaultCallContext(circuit, vaultAddr, vaultState, priv, { sim, now: VAULT_NOW });

    beforeEach(async () => {
      sim = await AccountSimulator.liveAccount([A, B], 2n);
      sim.at(VAULT_NOW);

      vault = newVault();
      vaultAddr = sampleContractAddress();
      priv = { coin: { nonce: bytes(0x77), color: TOKEN_BYTES, value: 1_000n, mt_index: 0n } };
      const init = await vault.initialState(createConstructorContext<VaultPrivate>({}, BLOCK), {
        bytes: fromHex(sim.address)
      });
      vaultState = init.currentContractState;
    });

    /** Raises an adoption round for `v` and takes it to the account's threshold. */
    const adoptionRound = async (v: Uint8Array, c: Change) => {
      const payload = pureCircuits.adoptVaultPayload(v);
      await sim.as(carrying(sim, A, c)).propose(payload);
      const id = sim.proposalId(payload, c.salt);
      await sim.as(carrying(sim, B, c)).approve(id);
      return id;
    };

    /** The same, for a retirement. */
    const retirementRound = async (v: Uint8Array, c: Change) => {
      const payload = retirePayloadOf(v);
      await sim.as(carrying(sim, A, c)).propose(payload);
      const id = sim.proposalId(payload, c.salt);
      await sim.as(carrying(sim, B, c)).approve(id);
      return id;
    };

    /** Puts one note in the vault, so a retirement has something to refuse over. */
    const fund = async () => {
      const { coin, args } = aDepositInto(vaultState, { color: TOKEN_BYTES, value: 1_000n }, 0x77n);
      priv = { coin: { ...coin, mt_index: 0n } };
      const dep = await vault.impureCircuits.deposit(ctx('deposit'), ...args);
      vaultState = dep.context.callContext.currentQueryContext.state;
    };

    /** Retires through the vault, which is the only route there is. */
    const retire = async (id: Uint8Array, c: Change) => {
      const r = await vault.impureCircuits.retire(ctx('retire'), id, c.salt);
      vaultState = r.context.callContext.currentQueryContext.state;
      sim.adoptFromCall(r.context);
      return r;
    };

    it("ADOPTS a vault through a round at the account's own threshold", async () => {
      const c = govChange(81);
      expect(sim.adopted(vaultBytes())).toBe(false);

      const id = await adoptionRound(vaultBytes(), c);
      await sim.as(carrying(sim, A, c)).adopt(vaultBytes(), id);

      expect(sim.adopted(vaultBytes())).toBe(true);
      /* And the proposal is spent, exactly as every other governance proposal is. */
      expect(sim.isOpen(id)).toBe(false);
    });

    it('publishes HOW MANY vaults a company runs, which is the decided cost', async () => {
      /* How many vaults a company runs is public by design; a change that made the set private
       * would fail here rather than in a review. */
      const c1 = govChange(82);
      await sim.as(carrying(sim, A, c1)).adopt(vaultBytes(), await adoptionRound(vaultBytes(), c1));
      const c2 = govChange(83);
      await sim.as(carrying(sim, A, c2)).adopt(STRANGER, await adoptionRound(STRANGER, c2));

      expect(sim.ledger.vaults.size()).toBe(2n);
    });

    it('refuses an adoption from somebody who is not a signer', async () => {
      const c = govChange(84);
      const id = await adoptionRound(vaultBytes(), c);
      /* RED WHEN somebody not seated can adopt: their device offers a path for its own leaf beside a signer's
       * siblings, so the witness answers and the circuit refuses. */
      const offering = sim.dishonest(carrying(sim, C, c), { ...sim.pathFor(A), leaf: sim.leafOf(C) });
      await expect(sim.as(offering).adopt(vaultBytes(), id)).rejects.toThrow(
        /(?<!you are )not a signer on this account/
      );
      expect(sim.adopted(vaultBytes())).toBe(false);
    });

    it('refuses an adoption before the account threshold is met', async () => {
      const c = govChange(85);
      const payload = pureCircuits.adoptVaultPayload(vaultBytes());
      await sim.as(carrying(sim, A, c)).propose(payload);
      const id = sim.proposalId(payload, c.salt);
      /* A's raise counted A: one approval of two. */

      await expect(sim.as(carrying(sim, A, c)).adopt(vaultBytes(), id)).rejects.toThrow(/not enough approvals yet/i);
      expect(sim.adopted(vaultBytes())).toBe(false);
    });

    it('REFUSES TO ADOPT A VAULT THE PROPOSAL DID NOT NAME', async () => {
      /* A round approved for the company's own vault, replayed against an address the signers never saw:
       * the vault is inside the payload, so the id does not recompute. */
      const c = govChange(86);
      const id = await adoptionRound(vaultBytes(), c);

      await expect(sim.as(carrying(sim, A, c)).adopt(STRANGER, id)).rejects.toThrow(
        /does not authorise adopting this vault/i
      );
      expect(sim.adopted(STRANGER)).toBe(false);
    });

    it('refuses to adopt the same vault twice rather than spending the proposal silently', async () => {
      const c1 = govChange(87);
      await sim.as(carrying(sim, A, c1)).adopt(vaultBytes(), await adoptionRound(vaultBytes(), c1));

      const c2 = govChange(88);
      const id2 = await adoptionRound(vaultBytes(), c2);
      await expect(sim.as(carrying(sim, A, c2)).adopt(vaultBytes(), id2)).rejects.toThrow(
        /already adopted that vault/i
      );
    });

    it('an approval to adopt is not an approval to retire, or to change a threshold', async () => {
      /* Domain separation, played rather than asserted: the payloads for adopting a vault and for setting its
       * threshold are different bytes, so a round raised for one is not a round for the other. */
      const v = vaultBytes();
      expect(toHex(pureCircuits.adoptVaultPayload(v))).not.toBe(toHex(retirePayloadOf(v)));
      expect(toHex(pureCircuits.adoptVaultPayload(v))).not.toBe(toHex(pureCircuits.setVaultThresholdPayload(v, 2n)));

      const c = govChange(89);
      const id = await adoptionRound(v, c);
      await expect(sim.as(carrying(sim, A, c)).setVaultThreshold(v, 3n, id)).rejects.toThrow(
        /does not authorise this vault threshold/i
      );
    });

    it("RETIRES an empty vault, and the proposal is the account's to approve", async () => {
      const c1 = govChange(90);
      await sim.as(carrying(sim, A, c1)).adopt(vaultBytes(), await adoptionRound(vaultBytes(), c1));
      expect(sim.adopted(vaultBytes())).toBe(true);

      const c2 = govChange(91);
      const id = await retirementRound(vaultBytes(), c2);
      await retire(id, c2);

      expect(sim.adopted(vaultBytes())).toBe(false);
      expect(sim.isOpen(id)).toBe(false);

      /* The retirement is recorded as membership and not a date: no circuit reads block time, and a time passed in
       * would be the caller's word; the date lives in the block that carries the write. */
      expect(sim.ledger.retiredAt.member(vaultBytes())).toBe(true);
    });

    it('RETIREMENT IS HALF BUILT: the retirement is logged and the STALE THRESHOLD SURVIVES', async () => {
      /* `setVaultThreshold` inserts and nothing removes, so a retired vault keeps its threshold. This goes red the day
       * someone closes that gap, and whoever closes it changes this test. */
      const c1 = govChange(94);
      await sim.as(carrying(sim, A, c1)).adopt(vaultBytes(), await adoptionRound(vaultBytes(), c1));

      // Give it a threshold of its own, through its own approved round.
      const c2 = govChange(95);
      const payload = pureCircuits.setVaultThresholdPayload(vaultBytes(), 2n);
      await sim.as(carrying(sim, A, c2)).propose(payload);
      const tid = sim.proposalId(payload, c2.salt);
      await sim.as(carrying(sim, B, c2)).approve(tid);
      await sim.as(carrying(sim, A, c2)).setVaultThreshold(vaultBytes(), 2n, tid);
      expect(sim.ledger.thresholds.member(vaultBytes())).toBe(true);

      const c3 = govChange(96);
      await retire(await retirementRound(vaultBytes(), c3), c3);

      // The half that is built.
      expect(sim.adopted(vaultBytes())).toBe(false);
      expect(sim.ledger.retiredAt.member(vaultBytes())).toBe(true);

      // The half it did not. Not a passing assertion dressed as coverage — this
      // is the defect, stated.
      expect(sim.ledger.thresholds.member(vaultBytes())).toBe(true);
    });

    /** A vault takes no money until the account has adopted it and approved its first secret. */
    const startHere = () => {
      const circuits: StartCircuits<VaultPrivate> = vault.impureCircuits;
      return startTheVault({
        sim,
        vault: vaultBytes(),
        approvers: [A, B],
        now: VAULT_NOW,
        call: async (circuit, ...a) => {
          const r = await circuits[circuit](
            vaultCallContext(circuit, vaultAddr, vaultState, {}, { sim, now: VAULT_NOW }),
            ...a
          );
          vaultState = r.context.callContext.currentQueryContext.state;
          carryTheAccount(sim, r.context);
        }
      });
    };

    it('THE ONE THAT MATTERS: a vault still holding notes is retired, keeps them, and takes no more', async () => {
      /* Retiring never needs the vault empty, so no outsider can block it by paying in; the vault marks itself retired
       * before it asks the account, so a retired vault takes no more deposits. */
      const c1 = govChange(92);
      await sim.as(carrying(sim, A, c1)).adopt(vaultBytes(), await adoptionRound(vaultBytes(), c1));
      await startHere();
      await fund();
      expect(ledgerOf(vaultState).notes.size()).toBe(1n);

      const c2 = govChange(93);
      const id = await retirementRound(vaultBytes(), c2);
      /* RED WHEN retiring refuses a vault that holds money. */
      await retire(id, c2);
      expect(sim.adopted(vaultBytes())).toBe(false);
      expect(sim.isOpen(id)).toBe(false);
      /* RED WHEN retiring takes or drops what the vault holds. */
      expect(ledgerOf(vaultState).notes.size()).toBe(1n);
      /* RED WHEN the vault stops marking itself, or stops refusing money once marked. */
      expect(ledgerOf(vaultState).retired).toBe(true);
      await expect(fund()).rejects.toThrow(/has been retired, so it takes no more money/);
    });

    it('refuses to retire a vault this account never adopted', async () => {
      const c = govChange(94);
      const id = await retirementRound(vaultBytes(), c);
      await expect(retire(id, c)).rejects.toThrow(/has not adopted that vault/i);
    });

    it("refuses a retirement claimed without the proposal's salt", async () => {
      /* The salt stands in for `requireSigner`, which a cross-contract callee cannot use (a contract holds no key);
       * without the right salt the id does not recompute. */
      const c = govChange(95);
      await sim.as(carrying(sim, A, c)).adopt(vaultBytes(), await adoptionRound(vaultBytes(), c));
      const c2 = govChange(96);
      const id = await retirementRound(vaultBytes(), c2);

      await expect(vault.impureCircuits.retire(ctx('retire'), id, bytes(0xee))).rejects.toThrow(
        /does not authorise this change to this vault/i
      );
    });

    it('refuses a retirement that has not reached the account threshold', async () => {
      const c = govChange(97);
      await sim.as(carrying(sim, A, c)).adopt(vaultBytes(), await adoptionRound(vaultBytes(), c));

      const c2 = govChange(98);
      const payload = retirePayloadOf(vaultBytes());
      await sim.as(carrying(sim, A, c2)).propose(payload);
      const id = sim.proposalId(payload, c2.salt);
      /* A's raise counted A: one approval of two. */

      await expect(retire(id, c2)).rejects.toThrow(/not enough approvals yet/i);
      expect(sim.adopted(vaultBytes())).toBe(true);
    });

    it('A RETIRED VAULT CAN STILL PAY, and that is the decision rather than an oversight', async () => {
      /* Nothing on the spend path consults `vaults`: retirement stops the product offering a vault, and a wrongly retired vault's
       * money stays movable. A later change that narrows this fails here. */
      const c1 = govChange(99);
      await sim.as(carrying(sim, A, c1)).adopt(vaultBytes(), await adoptionRound(vaultBytes(), c1));
      /* Started and funded while it is the company's: a retired vault can be given no secret and takes no money. */
      await startHere();
      await fund();
      const c2 = govChange(100);
      await retire(await retirementRound(vaultBytes(), c2), c2);
      expect(sim.adopted(vaultBytes())).toBe(false);

      /* Now pay somebody out of it. */
      const c3 = govChange(101);
      const leaves: PayoutLeafInput[] = [
        {
          details: toHex(vaultCircuits.payoutDetails(ALICE, TOKEN_BYTES, 250n, bytes(0x40))),
          nonce: toHex(bytes(0xc1))
        }
      ];
      const tree = payoutTreeOf(leaves, [250n], TOKEN_BYTES);
      const payload = pureCircuits.runPayload(fromHex(tree.root), tree.payees, WIN_FROM, WIN_UNTIL, 0n);
      await sim.as(carrying(sim, A, c3)).proposeRun({
        root: fromHex(tree.root),
        payees: tree.payees,
        from: WIN_FROM,
        until: WIN_UNTIL,
        vault: vaultBytes()
      });
      const id = sim.proposalId(payload, c3.salt, vaultBytes());
      await sim.as(carrying(sim, B, c3)).approve(id);

      /* RED WHEN the account's payment step refuses a vault it has retired. */
      const paid = await vault.impureCircuits.payout(
        ctx('payout'),
        vaultRunOf({
          proposal: id,
          vault: vaultBytes(),
          tree,
          i: 0,
          opensAt: WIN_FROM,
          closesAt: WIN_UNTIL,
          salt: c3.salt,
          nonce: bytes(0xc1)
        }),
        ALICE,
        TOKEN_BYTES,
        250n,
        bytes(0x40),
        noFurtherNote()
      );

      expect(vaultLedger(paid.context.callContext.currentQueryContext.state).payments).toBe(1n);
      /* And the account recorded it. */
      expect(
        accountLedger(paid.context.queryContexts[sim.address]!.state).movements.member(
          pureCircuits.paidOnceOf(bytes(0xc1))
        )
      ).toBe(true);
    });
    it("A RETIRED VAULT STILL HOLDING MONEY IS ADOPTED AGAIN AT THE COMPANY'S THRESHOLD AND PAID OUT OF, AND TAKES NO MORE", async () => {
      const P: AccountStartPure = pureCircuits;
      const first = adoptionRoundOf(P, vaultAddr);
      const c1 = { ...govChange(110), salt: fromHex(first.salt) };
      await sim.as(carrying(sim, A, c1)).adopt(vaultBytes(), await adoptionRound(vaultBytes(), c1));
      await startHere();
      /* Money paid in before the retire, which retiring leaves where it is. */
      await fund();
      const c2 = govChange(111);
      const retiredBy = await retirementRound(vaultBytes(), c2);
      await retire(retiredBy, c2);

      /* The first adoption made again is the same proposal, opened afresh: carrying it closed it with its approvals. */
      await sim.as(carrying(sim, A, c1)).propose(pureCircuits.adoptVaultPayload(vaultBytes()));
      /* RED WHEN a carried proposal's approvals outlive it: the seat's approval of the first carrying would count again. */
      expect(sim.ledger.approvalCounts.lookup(fromHex(first.proposal)).read()).toBe(1n);
      await sim.as(carrying(sim, A, c1)).cancel(fromHex(first.proposal));

      const again = adoptionRoundOf(P, vaultAddr, toHex(retiredBy));
      const c3 = { ...govChange(112), salt: fromHex(again.salt) };
      const id = await adoptionRound(vaultBytes(), c3);
      /* RED WHEN a retired vault's adoption made again is not the one its retirement names. */
      expect(toHex(id)).toBe(again.proposal);
      await sim.as(carrying(sim, A, c3)).adopt(vaultBytes(), id);
      expect(sim.adopted(vaultBytes())).toBe(true);
      /* RED WHEN adopting it again opens it to money: its mark stays. */
      await expect(fund()).rejects.toThrow(/has been retired, so it takes no more money/);

      const c4 = govChange(113);
      const leaves: PayoutLeafInput[] = [
        {
          details: toHex(vaultCircuits.payoutDetails(ALICE, TOKEN_BYTES, 250n, bytes(0x40))),
          nonce: toHex(bytes(0xc2))
        }
      ];
      const tree = payoutTreeOf(leaves, [250n], TOKEN_BYTES);
      const payload = pureCircuits.runPayload(fromHex(tree.root), tree.payees, WIN_FROM, WIN_UNTIL, 0n);
      await sim.as(carrying(sim, A, c4)).proposeRun({
        root: fromHex(tree.root),
        payees: tree.payees,
        from: WIN_FROM,
        until: WIN_UNTIL,
        vault: vaultBytes()
      });
      const run = sim.proposalId(payload, c4.salt, vaultBytes());
      await sim.as(carrying(sim, B, c4)).approve(run);
      const paid = await vault.impureCircuits.payout(
        ctx('payout'),
        vaultRunOf({
          proposal: run,
          vault: vaultBytes(),
          tree,
          i: 0,
          opensAt: WIN_FROM,
          closesAt: WIN_UNTIL,
          salt: c4.salt,
          nonce: bytes(0xc2)
        }),
        ALICE,
        TOKEN_BYTES,
        250n,
        bytes(0x40),
        noFurtherNote()
      );
      /* RED WHEN: the money left in the retired vault cannot be paid out once the vault is adopted again. */
      expect(vaultLedger(paid.context.callContext.currentQueryContext.state).payments).toBe(1n);
    });
  }
);
