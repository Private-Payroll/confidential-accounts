import { fileURLToPath } from 'node:url';

import { toHex } from 'vaults-core/core/crypto.js';
import { SimulatedCommitments } from 'vaults-core/core/ledger.js';
import { MidnightCommitments } from 'vaults-core/midnight/commitments.js';
import { TEST_TOKEN, testToken } from 'vaults-core/testing/assets.js';
import { beforeAll, describe, expect, it } from 'vitest';

import { contractSourceText } from '../contract-sources.mjs';
import { pureCircuits } from '../managed/contract/index.js';
import { AccountSimulator, change, privateStateFor, TEST_TOKEN_BYTES, tokenBytes } from './simulator.js';

// The client computes commitments in TypeScript and the contract checks them in a circuit; if the two disagree nothing
// fails loudly and signers just stop being recognised, so these tests are what catches it.

// The account contract's source with its comments stripped, so a comment cannot satisfy a check on the code.
const codeOf = (): string =>
  contractSourceText(fileURLToPath(new URL('../..', import.meta.url)), 'contracts/src/ConfidentialAccount.compact')
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/\/\/[^\n]*/g, ' ');

// One exported circuit's body, so an assertion over it cannot pass on a tag padded in another circuit.
const bodyOf = (code: string, name: string): string => {
  const from = code.indexOf(`export circuit ${name}`);
  expect(from, `${name} is not exported from the account any more`).toBeGreaterThan(-1);
  let depth = 0;
  for (let i = code.indexOf('{', from); i > 0 && i < code.length; i += 1) {
    if (code[i] === '{') depth += 1;
    if (code[i] === '}' && (depth -= 1) === 0) return code.slice(from, i + 1);
  }
  throw new Error(`${name}'s body is never closed`);
};

describe('commitment schemes agree with the contract', () => {
  const ada = privateStateFor(1);
  const blake = privateStateFor(2);
  let sim: AccountSimulator;

  // `AccountSimulator.create` and not the constructor, which is private because building the initial state is async.
  beforeAll(async () => {
    // One founding signer at a threshold of one, the only shape the constructor produces; Blake is seated below through
    // an approved invitation.
    sim = await AccountSimulator.create(ada);
  });

  it('produces the same signer leaf as the contract', () => {
    const fromContract = sim.leafOf(blake);
    const fromClient = MidnightCommitments.signerLeaf(toHex(sim.publicKeyOf(blake)), toHex(blake.blinding));
    expect(fromClient).toBe(toHex(fromContract));
  });

  it('produces the same asset key as the contract', () => {
    // Both sides must derive the same asset key, or the change commitment one signer approves is not the one another
    // recomputes; the client hands over hex and the contract sees bytes, so this is where the two encodings meet.
    const fromContract = sim.assetKeyOf(ada, TEST_TOKEN_BYTES);
    const fromClient = MidnightCommitments.assetKey(TEST_TOKEN, toHex(ada.assetBlinding));
    expect(fromClient).toBe(toHex(fromContract));
  });

  it('produces a leaf the contract accepts for a real approval', async () => {
    // A signer seated under a client-computed leaf can approve: the assertion that catches a client and circuit scheme
    // mismatch.
    const leaf = MidnightCommitments.signerLeaf(toHex(sim.publicKeyOf(blake)), toHex(blake.blinding));
    // Blake takes his seat through an approved invitation; the leaf the chain seats must be the one
    // `MidnightCommitments.signerLeaf` computed on the client, and Blake proves membership against it below.
    const clientLeaf = Uint8Array.from(Buffer.from(leaf, 'hex'));
    await sim.seatSigner(blake, [ada], 76);
    /* RED WHEN: the client's leaf is not the leaf the chain seats for the same key and blinding. */
    expect(sim.ledger.signerLeaves.member(clientLeaf)).toBe(true);

    const c = change(0n, 77);
    const payload = new Uint8Array(32);
    await sim.as(sim.applying(ada, c)).propose(payload);
    const id = sim.proposalId(payload, c.salt);

    // The real assertion: Blake, holding only his own secret and blinding,
    // proves membership against a leaf the CLIENT computed.
    await expect(sim.as(sim.applying(blake, c)).approve(id)).resolves.not.toThrow();
    /* Ada's raise and Blake's approval. */
    expect(sim.approvalsFor(id)).toBe(2n);
  });

  it('refuses an amount too wide for the contract, in both directions', () => {
    // The circuit takes `Uint<128>` and a `BigInt` has no width, so an over-wide amount fails inside the circuit after
    // proving; driven through `changeCommitment`, which carries every proposal's amount through `checkAmount`.
    const key = 'aa'.repeat(32),
      batch = 'cc'.repeat(32),
      salt = 'bb'.repeat(32);
    expect(() => MidnightCommitments.changeCommitment(key, -1n, batch, salt)).toThrow(/negative/);
    expect(() => MidnightCommitments.changeCommitment(key, 1n << 128n, batch, salt)).toThrow(/Uint<128>/);
    // The largest value that DOES fit is accepted, so the boundary is tested
    // from both sides rather than only from the failing one.
    expect(() => MidnightCommitments.changeCommitment(key, (1n << 128n) - 1n, batch, salt)).not.toThrow();
  });

  it('is a different scheme from the simulated one, and says so', () => {
    // If these coincided, the Midnight adapter would have been pointed at the simulated scheme, which works in tests
    // and fails on chain.
    const pk = toHex(sim.publicKeyOf(blake));
    const b = toHex(blake.blinding);
    expect(MidnightCommitments.signerLeaf(pk, b)).not.toBe(SimulatedCommitments.signerLeaf(pk, b));
    expect(MidnightCommitments.describe()).toMatch(/provable/);
    expect(SimulatedCommitments.describe()).toMatch(/not provable/);
  });
});

// The mirror above cannot say whether either side is right: both call the same generated circuit, so breaking its body moves
// both together. These tests state which inputs a commitment must tell apart, and pin the circuit, not any settlement rule.
describe('what a commitment names, which no mirror can check', () => {
  // Read off the contract's own exports, not the adapter, so this describe does not inherit the adapter's argument order
  // or encoding.
  const b = (n: number): Uint8Array => Uint8Array.from({ length: 32 }, (_, i) => (i + n) & 0xff);
  /** A token's 32 bytes, from its 64 hex characters. */
  const asset = (token: string): Uint8Array => tokenBytes(token);

  it('the asset key BINDS THE ACCOUNT BLINDING, so two companies holding one asset do not share a key', () => {
    // An asset key is the account's, not the asset's: keyed by the plain code, every account holding one token would share a key.
    // Every signer derives the same key from the account's blinding, so different blindings over one asset must not collide.
    const ONE_TOKEN = asset(testToken('one token'));
    const keys = [b(10), b(60), b(110), b(160)].map((blinding) => toHex(pureCircuits.assetKeyOf(ONE_TOKEN, blinding)));
    expect(new Set(keys).size).toBe(keys.length);

    // Named singly as well as by the set, so a failure says which rule broke
    // rather than only that a count was wrong.
    expect(toHex(pureCircuits.assetKeyOf(ONE_TOKEN, b(10)))).not.toBe(toHex(pureCircuits.assetKeyOf(ONE_TOKEN, b(60))));
  });

  it("the asset key names the ASSET, so one account's two tokens do not share a key", () => {
    // One blinding, four assets, four keys, so an account's tokens do not key the same. This is not what refuses a payment in
    // the wrong token: the token inside `payoutDetails` does.
    const blinding = b(10);
    const keys = ['first', 'second', 'third', 'fourth'].map((label) =>
      toHex(pureCircuits.assetKeyOf(asset(testToken(label)), blinding))
    );
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('the approved change NAMES ITS ASSET, so two changes alike but for the token are two commitments', () => {
    // The change commitment carries the asset key, so changes alike but for the asset are two commitments. The commitment is stored
    // and never opened, so this pins the circuit; the token inside `payoutDetails` is what refuses a payment in another token.
    const amount = 20_000n,
      batch = b(6),
      salt = b(7);
    const commitments = [b(20), b(70), b(120), b(170)].map((key) =>
      toHex(pureCircuits.changeCommitmentOf(key, amount, batch, salt))
    );
    expect(new Set(commitments).size).toBe(commitments.length);

    expect(toHex(pureCircuits.changeCommitmentOf(b(20), amount, batch, salt))).not.toBe(
      toHex(pureCircuits.changeCommitmentOf(b(70), amount, batch, salt))
    );
  });

  it('a change commitment tells apart every field it carries, not only the asset', () => {
    // The asset key is not the only field a signer trusts: the amount, batch and salt must each change the commitment too.
    const KEY = b(20),
      AMOUNT = 20_000n,
      BATCH = b(6),
      SALT = b(7);
    const base = toHex(pureCircuits.changeCommitmentOf(KEY, AMOUNT, BATCH, SALT));

    expect(toHex(pureCircuits.changeCommitmentOf(KEY, AMOUNT + 1n, BATCH, SALT))).not.toBe(base);
    expect(toHex(pureCircuits.changeCommitmentOf(KEY, AMOUNT, b(66), SALT))).not.toBe(base);
    expect(toHex(pureCircuits.changeCommitmentOf(KEY, AMOUNT, BATCH, b(77)))).not.toBe(base);

    // And it is a function: the same four inputs give the same answer twice,
    // or none of the inequalities above would mean anything.
    expect(toHex(pureCircuits.changeCommitmentOf(KEY, AMOUNT, BATCH, SALT))).toBe(base);
  });

  // The tests above are injectivity tests, which a swap of two same-typed arguments survives; only a fixed value catches a swap,
  // so the vectors below pin the outputs, and source assertions stand in for a circuit that has no vector.
  describe('AND IT READS THEM IN THE RIGHT ORDER — the fixed vectors', () => {
    // Distinct on purpose: no two same-typed arguments are equal, because an input with two equal arguments survives a swap.
    /* A token whose 32 bytes are the ones these vectors were pinned with: three bytes, then zeros. */
    const ASSET = asset('474250' + '00'.repeat(29));
    const BLINDING = b(1);
    const KEY = b(2),
      BATCH = b(3),
      SALT = b(4);
    // The top bit of the `Uint<128>` is set, so narrowing `amount` to 64 bits moves the commitment, which a 64-bit value would not;
    // it stays well below `MAX_AMOUNT` in `packages/core/src/midnight/commitments.ts`.
    const AMOUNT = (1n << 127n) + 12345678901234567890n;

    it('assetKeyOf(asset, blinding) — the asset is the value and the blinding is the opening', () => {
      expect(toHex(pureCircuits.assetKeyOf(ASSET, BLINDING))).toBe(
        '32c0adc78a1f7b371bb49bea21c80b3c09f4f253320e87a9dfa74e8ad3a448ef'
      );
      // The swap moves the value, so the literal above pins an order and not only a number.
      expect(toHex(pureCircuits.assetKeyOf(BLINDING, ASSET))).not.toBe(toHex(pureCircuits.assetKeyOf(ASSET, BLINDING)));
    });

    it('changeCommitmentOf(assetKey, amount, batch, salt) — three same-typed arguments, one order', () => {
      const base = toHex(pureCircuits.changeCommitmentOf(KEY, AMOUNT, BATCH, SALT));
      /* RED WHEN: the commitment's inputs, their order or what `persistentCommit` does change. */
      expect(base).toBe('b927678ff6f104a2444b9dcf1519bb9e6d197b905d23bc5b53a8a2915cc35058');

      // The body's text is asserted too, so a failure names the separator or the element that moved.
      const body = bodyOf(codeOf(), 'changeCommitmentOf');

      expect(
        body,
        'changeCommitmentOf has lost its domain separator. Without it this ' +
          'derivation sits in the same commitment family as signerLeaf and proposalIdOf with ' +
          'nothing in the circuit keeping it out of their outputs — what kept it out was that ' +
          'callers happen to pass an asset key, which is an assumption about call sites and ' +
          'not a property of the function.'
      ).toContain('pad(32, "midnight-accounts:change:")');

      expect(
        body,
        'changeCommitmentOf commits over three elements again, which is the family ' +
          "the untagged body shared with the two tagged derivations and with the vault's " +
          'payout details.'
      ).toContain('persistentCommit<Vector<4, Bytes<32>>>');

      // The order as one whitespace-normalised string, so re-wrapping the source does not redden it and any transposition does.
      expect(
        body.replace(/\s+/g, ' '),
        'changeCommitmentOf reads its elements in a different order. Nothing else in this ' +
          'suite goes red for that: every behavioural test takes both sides from the contract, ' +
          'so a relabelling returns silently.'
      ).toContain('[pad(32, "midnight-accounts:change:"), assetKey, ' + 'amount as Field as Bytes<32>, batch], salt');

      // Masking the amount to its low 64 bits must move the answer, which shows it is committed at 128 bits.
      expect(toHex(pureCircuits.changeCommitmentOf(KEY, AMOUNT & ((1n << 64n) - 1n), BATCH, SALT))).not.toBe(base);

      // Each transposition of `assetKey`, `batch` and `salt` on its own line, so a failure says which pair moved.
      expect(toHex(pureCircuits.changeCommitmentOf(BATCH, AMOUNT, KEY, SALT))).not.toBe(base);
      expect(toHex(pureCircuits.changeCommitmentOf(SALT, AMOUNT, BATCH, KEY))).not.toBe(base);
      expect(toHex(pureCircuits.changeCommitmentOf(KEY, AMOUNT, SALT, BATCH))).not.toBe(base);
    });
  });

  // `signerLeaf` and `proposalIdOf` each pad their own domain tag, so a leaf and an id cannot be one value under a relabelling.
  // Their source text is asserted because every behavioural test takes both sides from the contract and stays green if a tag is stripped.
  describe('a signer leaf and a proposal id are different families', () => {
    it('signerLeaf pads its own domain tag into the commitment', () => {
      const body = bodyOf(codeOf(), 'signerLeaf');
      expect(
        body,
        'signerLeaf has lost its domain separator. Without it signerLeaf(X, Y, Z) ' +
          'and proposalIdOf(X, Z, Y) are the same 32 bytes, so a signer leaf and a proposal id ' +
          'are one value under a relabelling. Nothing else in this suite goes red for ' +
          'this: every behavioural test takes both sides from the contract, so the collision ' +
          'returns silently.'
      ).toContain('pad(32, "midnight-accounts:signer-leaf:")');
      expect(
        body,
        'signerLeaf commits over a two-vector again, which is the shape that ' + 'collided with proposalIdOf.'
      ).toContain('persistentCommit<Vector<3, Bytes<32>>>');
    });

    it('proposalIdOf pads its own domain tag into the commitment', () => {
      const body = bodyOf(codeOf(), 'proposalIdOf');
      expect(
        body,
        'proposalIdOf has lost its domain separator. Without it proposalIdOf(X, Z, Y) ' +
          'and signerLeaf(X, Y, Z) are the same 32 bytes, so a proposal id and a signer leaf are ' +
          'one value under a relabelling. Nothing else in this suite goes red for this.'
      ).toContain('pad(32, "midnight-accounts:proposal-id:")');
      expect(
        body,
        'proposalIdOf commits over a two-vector again, which is the shape that ' + 'collided with signerLeaf.'
      ).toContain('persistentCommit<Vector<3, Bytes<32>>>');
    });

    // Two circuits that pad the same string are separated from everything but each other. Account contract only: the vault's
    // tags carry the `midnight-vault:` prefix and are not read here.
    it('no two domain tags in the account contract are the same string', () => {
      const tags = [...codeOf().matchAll(/pad\(32, "([^"]+)"\)/g)].map((m) => m[1]);
      expect(tags.length, 'the contract pads no domain tags at all, which cannot be right').toBeGreaterThan(1);
      expect(new Set(tags).size, `two derivations pad the same domain string: ${tags.join(', ')}`).toBe(tags.length);
    });

    // The property itself, from the circuits: every permutation of three distinct arguments, since the claim is that none collides.
    it('a signer leaf is not a proposal id under any permutation of three arguments', () => {
      const X = b(11),
        Y = b(12),
        Z = b(13);
      const leaf = toHex(pureCircuits.signerLeaf(X, Y, Z));
      /* RED WHEN: either derivation's inputs, their order or its tag change, so a leaf or an id a company holds moves. */
      expect(leaf).toBe('8a084ef8b6da4b6829d8b89433d3e5cab7acbebe3f3d09c7a11f1bb9df11d7f8');
      expect(toHex(pureCircuits.proposalIdOf(X, Y, Z))).toBe(
        '8bcdabbd98169e613c0c90277cd5a83bb1958385fa3dd6ca4eb2fc6eab6cad52'
      );

      const permutations: readonly (readonly [Uint8Array, Uint8Array, Uint8Array])[] = [
        [X, Y, Z],
        [X, Z, Y],
        [Y, X, Z],
        [Y, Z, X],
        [Z, X, Y],
        [Z, Y, X]
      ];
      for (const [p, v, s] of permutations) {
        expect(
          toHex(pureCircuits.proposalIdOf(p, v, s)),
          'a proposal id equals a signer leaf under a permutation of the same three ' +
            'arguments. The two circuits decide who may approve a payment and ' +
            'what was approved, and a value that is both is a value neither check can rely on.'
        ).not.toBe(leaf);
      }

      // The leaf reads its own three arguments in one order, so the assertions above cannot be satisfied by a circuit that
      // ignores them.
      expect(toHex(pureCircuits.signerLeaf(X, Z, Y))).not.toBe(leaf);
      expect(toHex(pureCircuits.signerLeaf(Y, X, Z))).not.toBe(leaf);
    });
  });
});

// No fixed vector pins `signerLeaf`, `proposalIdOf` or `changeCommitmentOf`: a value can only be read off the recompiled
// circuit, so their bodies are asserted by source text above.
