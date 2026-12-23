/** The transcript instrument (`transcript.ts`) tested on real compiled calls: it finds what a call publishes, its
 * absence checks hold over a real cross-contract payout, and it goes red on a false value put where a ledger read takes it. */
import { fromHex, toHex } from 'vaults-core/core/crypto.js';
import { KEY_BYTES, sealedLengthOf } from 'vaults-core/midnight/on-chain-seal.js';
import { type PayoutLeafInput } from 'vaults-core/midnight/payout-tree.js';
import { noFurtherNote } from 'vaults-core/midnight/vault-step-notes.js';
import { beforeEach, describe, expect, it } from 'vitest';

import { pureCircuits } from '../managed/contract/index.js';
import { type Contract as Vault, pureCircuits as vaultCircuits } from '../managed-vault/contract/index.js';
import {
  aDepositInto,
  aStartedVault,
  vaultCallContext,
  type VaultPrivate,
  type VaultState
} from './a-vault-spending-one-note.js';
import { provingKeysHere } from './keys-on-disk.js';
import {
  AccountSimulator,
  type Change,
  change,
  PAY_RECORD_KEY,
  payoutTreeOf,
  privateStateFor,
  sumArgsOf,
  vaultRunOf
} from './simulator.js';
import { asHex, encodeUint, Transcript } from './transcript.js';

/* A vault's call into its account binds to the account's verifier keys, read from this build's own keys folder. */
const ACCOUNT_KEYS_ON_DISK = provingKeysHere(['account']);

const NOW = 1_800_000_000;
const WIN_FROM = BigInt(NOW - 3_600);
const WIN_UNTIL = BigInt(NOW + 3_600);

const bytes = (n: number) => new Uint8Array(32).fill(n);
const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');

const A = privateStateFor(1);
const B = privateStateFor(2);

const TOKEN_BYTES = bytes(0x9b);
/** A payee's shielded public key. THIS IS "WHO IS BEING PAID". */
const ALICE = bytes(0x0a);
const BOB = bytes(0x0b);
const CAROL = bytes(0x0c);

/** THIS IS "HOW MUCH". Three distinct amounts, so a hit names one of them. */
const TO_ALICE = 250n;
const TO_BOB = 400n;
const TO_CAROL = 700n;

const govChange = (seed: number): Change => change(0n, seed);

describe('§1 — the runtime hands a test the public transcript of a real circuit call', () => {
  /* What the rest depends on: a call this repository's tests already make hands back its public transcript. */
  it('a governance propose publishes a non-empty transcript, and the instrument reads it', async () => {
    const sim = await AccountSimulator.liveAccount([A], 1n);
    const tape = Transcript.watch(sim.contract).clear();

    await sim.propose(bytes(7));

    const t = tape.last;
    t.assertNotVacuous();
    expect(t.calls).toHaveLength(1);
    expect(t.calls[0]!.circuitId).toBe('propose');
    /* No pin on the op count, which nothing certifies: only that ledger operations are there. */
    expect(t.opCount).toBeGreaterThan(0);
    expect(t.calls[0]!.tags).toContain('member');
    tape.stop();
  });
});

describe('§2 — the positive control: the instrument can find what IS published', () => {
  /* Without a check that the instrument finds what is published, every absence check below could pass over nothing. */
  it('finds the run window, which the contract writes to runWindow in the clear', async () => {
    const sim = await AccountSimulator.liveAccount([A], 1n);
    sim.at(NOW);
    const tape = Transcript.watch(sim.contract).clear();
    const c = govChange(41);
    const tree = payoutTreeOf([{ details: toHex(bytes(1)), nonce: toHex(bytes(101)) }]);

    await sim.as(sim.applying(A, c)).proposeRun({
      root: fromHex(tree.root),
      payees: tree.payees,
      from: WIN_FROM,
      until: WIN_UNTIL,
      vault: bytes(0xa1)
    });

    /* A run's window is public by design (the amount, the payee and the asset are not), so the instrument must see it. */
    tape.last.assertPublishes({
      'the moment the run window opens': WIN_FROM,
      'the moment the run window closes': WIN_UNTIL
    });
    tape.stop();
  });

  it('encodes a Uint the way the VM does, or every absence claim is vacuous', () => {
    /* As the VM writes it, measured above: little-endian, minimal length, zero as the empty string. A wrong encoding
     * would let every absence check pass by not looking. */
    expect(encodeUint(WIN_FROM)).toBe('f0c3496b');
    expect(encodeUint(WIN_UNTIL)).toBe('10e0496b');
    expect(encodeUint(250n)).toBe('fa');
    expect(encodeUint(3n)).toBe('03');
    expect(encodeUint(0n)).toBe('');
    expect(asHex(ALICE)).toBe(hex(ALICE));
  });
});

describe.skipIf(!ACCOUNT_KEYS_ON_DISK)(
  '§3 — the three privacy priorities, over a real cross-contract payout [needs contracts/managed/keys; `npm run compact` builds them]',
  () => {
    /* The product's money path: a vault pays one payee of an approved run by calling into the account, and the context
     * hands back both contracts' transcripts. How many payouts a run makes is not covered here (see §3c). */
    let sim: AccountSimulator;
    let vault: Vault<VaultPrivate>;
    let vaultAddr: string;
    let vaultState: VaultState;
    let priv: VaultPrivate;

    beforeEach(async () => {
      sim = await AccountSimulator.liveAccount([A, B], 2n);
      sim.at(NOW);
      ({ contract: vault, address: vaultAddr, state: vaultState } = await aStartedVault(sim, NOW, [A, B]));
      const { coin, args } = aDepositInto(vaultState, { color: TOKEN_BYTES, value: 5_000n }, 0x77n);
      priv = { coin: { ...coin, mt_index: 0n } };
      const dep = await vault.impureCircuits.deposit(
        vaultCallContext('deposit', vaultAddr, vaultState, priv, { sim, now: NOW }),
        ...args
      );
      vaultState = dep.context.callContext.currentQueryContext.state;
    });

    /** A three-payee run, approved, and everything a payer needs to pay one. */
    const approvedRun = async (c: Change) => {
      const payments = [
        { to: ALICE, amount: TO_ALICE, nonce: 0xc1 },
        { to: BOB, amount: TO_BOB, nonce: 0xc2 },
        { to: CAROL, amount: TO_CAROL, nonce: 0xc3 }
      ];
      const leaves: PayoutLeafInput[] = payments.map((p, i) => ({
        details: toHex(vaultCircuits.payoutDetails(p.to, TOKEN_BYTES, p.amount, bytes(0x40 + i))),
        nonce: toHex(bytes(p.nonce))
      }));
      /* The run's root commits to the token it pays in, which the vault hands the account. */
      const tree = payoutTreeOf(
        leaves,
        payments.map((p) => p.amount),
        TOKEN_BYTES
      );
      const payload = pureCircuits.runPayload(fromHex(tree.root), tree.payees, WIN_FROM, WIN_UNTIL, 0n);
      const vaultBytes = Uint8Array.from(Buffer.from(vaultAddr, 'hex'));
      await sim.as(sim.applying(A, c)).proposeRun({
        root: fromHex(tree.root),
        payees: tree.payees,
        from: WIN_FROM,
        until: WIN_UNTIL,
        vault: vaultBytes
      });
      const id = sim.proposalId(payload, c.salt, vaultBytes);
      await sim.as(sim.applying(B, c)).approve(id);
      return { tree, id, leaves, vaultBytes };
    };

    /** Pays ALICE her 250, through both contracts, and hands back the transcript. */
    const payAlice = async (c: Change) => {
      const run = await approvedRun(c);
      const r = await vault.impureCircuits.payout(
        vaultCallContext('payout', vaultAddr, vaultState, priv, { sim, now: NOW }),
        vaultRunOf({
          proposal: run.id,
          vault: run.vaultBytes,
          tree: run.tree,
          i: 0,
          opensAt: WIN_FROM,
          closesAt: WIN_UNTIL,
          salt: c.salt,
          nonce: bytes(0xc1)
        }),
        ALICE,
        TOKEN_BYTES,
        TO_ALICE,
        bytes(0x40),
        noFurtherNote()
      );
      return { run, transcript: Transcript.of(r.context) };
    };

    it('THE HEADLINE: a real payout publishes neither the amount nor the payee', async () => {
      const { transcript } = await payAlice(govChange(51));

      /* Both contracts' transcripts, depth first: the account's `recordPaymentFromVault`, then the vault's `payout`. */
      transcript.assertNotVacuous();
      /* RED WHEN the payment no longer reaches the account, or the trace drops either contract. */
      expect(transcript.calls.map((c) => c.circuitId)).toEqual(['recordPaymentFromVault', 'payout']);

      transcript.assertAbsent({
        // §3a — HOW MUCH.
        'the amount paid to this payee': TO_ALICE,
        'an amount approved for another payee in the same run': TO_BOB,
        'a third amount in the same run': TO_CAROL,
        // §3b — WHO.
        'the payee being paid': ALICE,
        'another payee of the same run': BOB,
        'a third payee of the same run': CAROL,
        // and the asset, which that list treats as part of "how much".
        'the token being paid in': TOKEN_BYTES
      });
    });

    it('§3a HOW MUCH — the amount survives being the thing the whole call is about', async () => {
      /* The amount is in the proof's private input, never in either contract's transcript. The Zswap output that moves the
       * money is not in this transcript at all, so this shows the contracts do not publish it, and no more. */
      const { transcript } = await payAlice(govChange(52));
      expect(transcript.occurrences(TO_ALICE)).toHaveLength(0);
      expect(transcript.occurrences(5_000n)).toHaveLength(0); // nor the vault's balance
    });

    it('§3b WHO — the payee is thirty-two bytes and none of them reach the transcript', async () => {
      /* A 32-byte needle cannot collide with a field index or a small constant, so any hit here would be real. */
      const { transcript, run } = await payAlice(govChange(53));
      for (const who of [ALICE, BOB, CAROL]) {
        expect(transcript.occurrences(who)).toHaveLength(0);
      }
      /* Nor the payout leaf, which commits to the payee and the amount together. */
      expect(transcript.occurrences(fromHex(run.tree.leaves[0]!))).toHaveLength(0);

      /* The leaf is not published, but `paidMovementOf(leaf)`, an unblinded hash of it, is: anyone who can rebuild a
       * candidate leaf, as every signer can, can confirm that payment happened. */
      transcript.assertPublishes({
        'the movement, which is an unblinded hash of the payout leaf': pureCircuits.paidMovementOf(
          fromHex(run.tree.leaves[0]!)
        )
      });
    });

    it('and BOTH contract addresses are published, which absence claims must not obscure', async () => {
      /* Which contracts a transaction calls is public on Midnight: the call publishes the account's address and the vault's. */
      const { transcript } = await payAlice(govChange(55));
      transcript.assertPublishes({
        'the account contract being called': Uint8Array.from(Buffer.from(String(sim.address), 'hex')),
        'the vault contract making the call': Uint8Array.from(Buffer.from(vaultAddr, 'hex'))
      });
    });

    it('§3c HOW MANY — NOT COVERED, and this test records why rather than pretending', async () => {
      const { transcript, run } = await payAlice(govChange(54));
      expect(run.tree.payees).toBe(3n);

      /* Not covered: a count of 3 encodes as the byte `03`, as a field index does, so every hit is structural; and a
       * run's payout count is public across its settlement transactions, which no one transcript shows. */
      const three = transcript.occurrences(3n);
      /* Without hits to check, both assertions below would pass over nothing. */
      expect(three.length).toBeGreaterThan(0);
      const asValue = three.filter((p) => p.kind === 'push');
      expect(asValue).toHaveLength(0);
      /* And every hit is structural, which is why this priority is open. */
      expect(three.every((p) => p.kind === 'key' || p.kind === 'popeq')).toBe(true);
    });
  }
);

describe('§4 — the worked example: what a LEDGER READ does to the transcript', () => {
  /* A ledger read publishes its argument though it writes nothing: `recordPaymentFromVault` reads the run's vault's
   * threshold, so the vault id reaches the transcript while the ledger state is unchanged. */
  it('a ledger read pushes its argument into the transcript verbatim and writes nothing', async () => {
    const sim = await AccountSimulator.liveAccount([A, B], 2n);
    sim.at(NOW);
    const VAULT = bytes(0xa1);
    await sim.adoptVault(VAULT, [A, B]);
    const c = govChange(61);
    const payments = [{ details: toHex(bytes(1)), nonce: toHex(bytes(101)) }];
    const tree = payoutTreeOf(payments);
    const payload = pureCircuits.runPayload(fromHex(tree.root), tree.payees, WIN_FROM, WIN_UNTIL, 0n);
    await sim.as(sim.applying(A, c)).proposeRun({
      root: fromHex(tree.root),
      payees: tree.payees,
      from: WIN_FROM,
      until: WIN_UNTIL,
      vault: VAULT
    });
    const id = sim.proposalId(payload, c.salt, VAULT);
    await sim.as(sim.applying(B, c)).approve(id);

    /* Only the payment is recorded, so the fixture's own calls do not count. */
    const tape = Transcript.watch(sim.contract).clear();
    const before = JSON.stringify(sim.ledger, (_k, v) =>
      v instanceof Uint8Array ? hex(v) : typeof v === 'bigint' ? String(v) : v
    );

    await sim.as(sim.applying(A, c)).recordPaymentFromVault({
      proposal: id,
      vault: VAULT,
      root: fromHex(tree.root),
      payees: tree.payees,
      from: WIN_FROM,
      until: WIN_UNTIL,
      salt: c.salt,
      details: fromHex(payments[0]!.details),
      nonce: fromHex(payments[0]!.nonce),
      ...sumArgsOf(tree, 0)
    });

    const t = tape.last;
    tape.stop();

    /* THE FIRST HALF: the read's argument is in the transcript, as a `push`. */
    const hits = t.occurrences(VAULT);
    expect(hits.length).toBeGreaterThan(0);
    expect(hits.some((h) => h.kind === 'push')).toBe(true);
    expect(t.calls[0]!.tags).toContain('member');

    /* Counting the vault id in the stringified ledger before and after the call sees no change: the read stored nothing. */
    const after = JSON.stringify(sim.ledger, (_k, v) =>
      v instanceof Uint8Array ? hex(v) : typeof v === 'bigint' ? String(v) : v
    );
    const occurrences = (hay: string, needle: string) => hay.split(needle).length - 1;
    expect(occurrences(after, hex(VAULT))).toBe(occurrences(before, hex(VAULT)));
  });

  it("and `propose` READS the vault: a run records its vault's bar when it is raised", async () => {
    /* A run records its vault's threshold when raised, so its vault is public from the raise, even if it is never paid.
     * RED WHEN: `propose` stops reading the vault's threshold, so a stricter vault's run is recorded at the looser bar. */
    const sim = await AccountSimulator.liveAccount([A], 1n);
    sim.at(NOW);
    const VAULT = bytes(0xa1);
    const tape = Transcript.watch(sim.contract).clear();
    const c = govChange(62);
    const tree = payoutTreeOf([{ details: toHex(bytes(1)), nonce: toHex(bytes(101)) }]);
    await sim.as(sim.applying(A, c)).proposeRun({
      root: fromHex(tree.root),
      payees: tree.payees,
      from: WIN_FROM,
      until: WIN_UNTIL,
      vault: VAULT
    });
    const t = tape.last;
    tape.stop();

    expect(t.calls[0]!.circuitId).toBe('propose');
    expect(t.occurrences(VAULT).length).toBeGreaterThan(0);
  });
});

describe('§5 — THE SENSITIVITY CONTROL: the instrument goes red, and what that does and does not prove', () => {
  /* A sensitivity control, not a leak: a payee's key put where a ledger read takes the vault id goes red in the
   * transcript while the ledger state shows nothing. The contract is unchanged; the vault id itself is public by design. */
  const plantedLeak = async () => {
    const sim = await AccountSimulator.liveAccount([A, B], 2n);
    sim.at(NOW);
    /* The payee's own key, put where the contract performs a ledger read. */
    const LEAKED = ALICE;
    await sim.adoptVault(LEAKED, [A, B]);
    const c = govChange(71);
    const payments = [{ details: toHex(bytes(1)), nonce: toHex(bytes(101)) }];
    const tree = payoutTreeOf(payments);
    const payload = pureCircuits.runPayload(fromHex(tree.root), tree.payees, WIN_FROM, WIN_UNTIL, 0n);
    await sim.as(sim.applying(A, c)).proposeRun({
      root: fromHex(tree.root),
      payees: tree.payees,
      from: WIN_FROM,
      until: WIN_UNTIL,
      vault: LEAKED
    });
    const id = sim.proposalId(payload, c.salt, LEAKED);
    await sim.as(sim.applying(B, c)).approve(id);

    const tape = Transcript.watch(sim.contract).clear();
    /* The ledger state, stringified and counted before and after the call. */
    const publicState = () =>
      JSON.stringify(sim.ledger, (_k, v) => (v instanceof Uint8Array ? hex(v) : typeof v === 'bigint' ? String(v) : v));
    const before = publicState();

    await sim.as(sim.applying(A, c)).recordPaymentFromVault({
      proposal: id,
      vault: LEAKED,
      root: fromHex(tree.root),
      payees: tree.payees,
      from: WIN_FROM,
      until: WIN_UNTIL,
      salt: c.salt,
      details: fromHex(payments[0]!.details),
      nonce: fromHex(payments[0]!.nonce),
      ...sumArgsOf(tree, 0)
    });
    const t = tape.last;
    tape.stop();
    return { sim, transcript: t, before, after: publicState(), leaked: LEAKED };
  };

  it('the SAME assertion that passes in §3 fails here, and says which op', async () => {
    const { transcript: t } = await plantedLeak();

    let caught: Error | undefined;
    try {
      t.assertAbsent({ 'the payee being paid': ALICE });
    } catch (e) {
      if (!(e instanceof Error)) throw e;
      caught = e;
    }

    expect(caught, 'THE INSTRUMENT DID NOT GO RED ON A VALUE IT CAN SEE').toBeDefined();
    expect(caught!.message).toContain('PUBLISHES A VALUE THIS TEST CALLS PRIVATE');
    expect(caught!.message).toContain('the payee being paid');
    /* It names the operation, because "expected 1 to be 0" teaches nobody. */
    expect(caught!.message).toMatch(/recordPaymentFromVault op \d+ as a push/);
  });

  it('and the LEDGER-STATE guard rail stays green on the same call', async () => {
    /* The leaked value never enters ledger state, so counting it in the stringified ledger sees nothing; only the
     * transcript shows it. */
    const { sim, transcript, before, after, leaked } = await plantedLeak();

    /* The transcript channel SEES it. */
    expect(transcript.occurrences(leaked).length).toBeGreaterThan(0);
    expect(transcript.occurrences(leaked).some((h) => h.kind === 'push')).toBe(true);

    /* The ledger state shows nothing: same call, same value. */
    const occurrences = (hay: string, needle: string) => hay.split(needle).length - 1;
    expect(occurrences(after, hex(leaked))).toBe(occurrences(before, hex(leaked)));

    // The stringified ledger renders only scalar fields, so it cannot see a leaked value; the transcript can.
    expect(after).not.toContain(hex(leaked));
    expect(before).not.toContain(hex(sim.leafOf(A)));
  });
});

describe('§6 — THE DEFECT FOUND IN THIS INSTRUMENT, PINNED', () => {
  /* The runtime drops a 32-byte value's trailing zero bytes when it pushes it, so a needle built at full width misses
   * about one value in 256 and an absence check passes over it. The value here is built to end in zero. */
  const TRAILING_ZERO = (() => {
    const b = new Uint8Array(32).fill(0x0a);
    b[31] = 0x00; // the byte the runtime drops
    return b;
  })();

  it('encodes a Bytes needle the way the VM writes the value', () => {
    expect(hex(TRAILING_ZERO)).toHaveLength(64);
    /* 31 bytes, not 32. */
    expect(asHex(TRAILING_ZERO)).toHaveLength(62);
    expect(asHex(TRAILING_ZERO)).toBe(hex(TRAILING_ZERO.slice(0, 31)));
    /* And a value with no trailing zero is untouched. */
    expect(asHex(ALICE)).toBe(hex(ALICE));
  });

  it('FINDS a published 32-byte value whose last byte is zero', async () => {
    const sim = await AccountSimulator.liveAccount([A, B], 2n);
    sim.at(NOW);
    await sim.adoptVault(TRAILING_ZERO, [A, B]);
    const c = govChange(91);
    const payments = [{ details: toHex(bytes(1)), nonce: toHex(bytes(101)) }];
    const tree = payoutTreeOf(payments);
    const payload = pureCircuits.runPayload(fromHex(tree.root), tree.payees, WIN_FROM, WIN_UNTIL, 0n);
    await sim.as(sim.applying(A, c)).proposeRun({
      root: fromHex(tree.root),
      payees: tree.payees,
      from: WIN_FROM,
      until: WIN_UNTIL,
      vault: TRAILING_ZERO
    });
    const id = sim.proposalId(payload, c.salt, TRAILING_ZERO);
    await sim.as(sim.applying(B, c)).approve(id);

    const tape = Transcript.watch(sim.contract).clear();
    await sim.as(sim.applying(A, c)).recordPaymentFromVault({
      proposal: id,
      vault: TRAILING_ZERO,
      root: fromHex(tree.root),
      payees: tree.payees,
      from: WIN_FROM,
      until: WIN_UNTIL,
      salt: c.salt,
      details: fromHex(payments[0]!.details),
      nonce: fromHex(payments[0]!.nonce),
      ...sumArgsOf(tree, 0)
    });
    const t = tape.last;
    tape.stop();

    /* RED WHEN: the needle is built at full width, so a published value ending in zero is never found. */
    const hits = t.occurrences(TRAILING_ZERO);
    expect(hits.length).toBeGreaterThan(0);
    expect(hits.some((h) => h.kind === 'push')).toBe(true);

    /* And it is genuinely the truncated form that is on the wire. */
    expect(t.published.some((p) => p.hex === hex(TRAILING_ZERO))).toBe(false);
    expect(t.published.some((p) => p.hex === hex(TRAILING_ZERO.slice(0, 31)))).toBe(true);
  });
});

describe.skipIf(!ACCOUNT_KEYS_ON_DISK)(
  '§7 — the tape keeps the whole call tree, not the entry circuit [needs contracts/managed/keys; `npm run compact` builds them]',
  () => {
    /* The tape keeps the whole call tree, callees first, not only the entry circuit: a vault watched through a payout
     * hands back the account's transcript too. */
    it("one watched cross-contract payout hands back BOTH contracts' transcripts", async () => {
      const sim = await AccountSimulator.liveAccount([A, B], 2n);
      sim.at(NOW);
      const { contract: vault, address: vaultAddr, state: started } = await aStartedVault(sim, NOW, [A, B]);
      const { coin, args } = aDepositInto(started, { color: TOKEN_BYTES, value: 5_000n }, 0x77n);
      const priv: VaultPrivate = { coin: { ...coin, mt_index: 0n } };
      const dep = await vault.impureCircuits.deposit(
        vaultCallContext('deposit', vaultAddr, started, priv, { sim, now: NOW }),
        ...args
      );
      const vaultState = dep.context.callContext.currentQueryContext.state;

      const c = govChange(95);
      const leaves: PayoutLeafInput[] = [
        {
          details: toHex(vaultCircuits.payoutDetails(ALICE, TOKEN_BYTES, TO_ALICE, bytes(0x40))),
          nonce: toHex(bytes(0xc1))
        }
      ];
      const tree = payoutTreeOf(leaves, [TO_ALICE], TOKEN_BYTES);
      const payload = pureCircuits.runPayload(fromHex(tree.root), tree.payees, WIN_FROM, WIN_UNTIL, 0n);
      const vaultBytes = Uint8Array.from(Buffer.from(vaultAddr, 'hex'));
      await sim.as(sim.applying(A, c)).proposeRun({
        root: fromHex(tree.root),
        payees: tree.payees,
        from: WIN_FROM,
        until: WIN_UNTIL,
        vault: vaultBytes
      });
      const id = sim.proposalId(payload, c.salt, vaultBytes);
      await sim.as(sim.applying(B, c)).approve(id);

      /* THE POINT: watch the VAULT, make one call, and require two back. */
      const tape = Transcript.watch(vault).clear();
      await vault.impureCircuits.payout(
        vaultCallContext('payout', vaultAddr, vaultState, priv, { sim, now: NOW }),
        vaultRunOf({
          proposal: id,
          vault: vaultBytes,
          tree,
          i: 0,
          opensAt: WIN_FROM,
          closesAt: WIN_UNTIL,
          salt: c.salt,
          nonce: bytes(0xc1)
        }),
        ALICE,
        TOKEN_BYTES,
        TO_ALICE,
        bytes(0x40),
        noFurtherNote()
      );

      const t = tape.last;
      tape.stop();

      /* RED WHEN the tape keeps only the entry circuit, or the payment no longer reaches the account. */
      expect(t.calls.map((x) => x.circuitId)).toEqual(['recordPaymentFromVault', 'payout']);
      /* And the absence claim still holds when it is made over the whole tree. */
      t.assertAbsent({ 'the payee': ALICE, 'the amount': TO_ALICE });
    });
  }
);

describe('§8 — what sealing and changing the pay key publish', () => {
  /* `sealToSeat` writes in the clear the seat a wrap is for, its writer's key and the wrap; `rotateCompanyKeys` the new
   * commitment and the previous key masked by the new one. Never a pay key itself or a signer's secret key. */
  const NEXT_KEY = Uint8Array.from({ length: 32 }, (_, i) => (i === 31 ? 0 : (i * 5 + 9) & 0xff));

  it("A WRAP publishes the seat it is for and its writer's key, and neither the pay key nor the writer's secret key", async () => {
    const sim = await AccountSimulator.liveAccount([A, B], 2n);
    const tape = Transcript.watch(sim.contract).clear();
    await sim.as(A).sealToSeat({ recipient: sim.leafOf(B), wrap: new Uint8Array(sealedLengthOf(KEY_BYTES)).fill(7) });
    const t = tape.last;
    tape.stop();

    t.assertNotVacuous();
    expect(t.calls.map((x) => x.circuitId)).toEqual(['sealToSeat']);
    const [writer] = [...sim.wrapsTo(sim.leafOf(B)).keys()];
    /* RED WHEN it stops writing the wrap under the seat and the writer the chain reads it by. */
    t.assertPublishes({ 'the seat the wrap is for': sim.leafOf(B), "the writer's key": fromHex(writer!) });
    /* RED WHEN the pay key, or the writer's secret key, reaches the transcript. */
    t.assertAbsent({ 'the pay key itself': PAY_RECORD_KEY, "the writer's secret key": A.secretKey });
  });

  it('A NEW EPOCH publishes its commitment, the masked previous key and the proposal it closes, and neither key', async () => {
    const sim = await AccountSimulator.liveAccount([A, B], 2n);
    const commitment = pureCircuits.payKeyCommitmentOf(NEXT_KEY);
    const payload = pureCircuits.payKeyPayload(commitment);
    const c = govChange(81);
    await sim.as(sim.applying(A, c)).propose(payload);
    const id = sim.proposalId(payload, c.salt);
    await sim.as(sim.applying(B, c)).approve(id);
    const tape = Transcript.watch(sim.contract).clear();
    await sim
      .as({ ...sim.applying(A, c), payKeys: { '0': PAY_RECORD_KEY, '1': NEXT_KEY } })
      .rotateCompanyKeys(commitment, id);
    const t = tape.last;
    tape.stop();

    expect(t.calls.map((x) => x.circuitId)).toEqual(['rotateCompanyKeys']);
    /* RED WHEN it stops writing the new commitment or the link where the chain can read them. */
    t.assertPublishes({
      'the new commitment': commitment,
      'the previous key, masked': sim.payKeyEpoch(1n)!.earlier,
      'the proposal it closes': id
    });
    /* RED WHEN either pay key, or the carrier's secret key, reaches the transcript. */
    t.assertAbsent({
      'the previous pay key': PAY_RECORD_KEY,
      'the new pay key': NEXT_KEY,
      "the carrier's secret key": A.secretKey
    });
  });
});
