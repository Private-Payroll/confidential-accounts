/** The extractor can be wrong without anything going red, so contract and kernel access are each tested both ways. */
import { fileURLToPath } from 'node:url';

import {
  ARTIFACTS,
  callSpansFlat,
  classifyQuery,
  fieldTablesDisagree,
  indexDescriptor,
  pathsFromLedgerFn,
  queriesIn,
  readContract,
  spanEnd,
  topLevelStrings
} from 'vaults-contracts/scripts/artifact-scan';
import { HEX64 } from 'vaults-core/core/crypto.js';
import { describe, expect, it } from 'vitest';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

/** The account's field-index descriptor. Named here so the fixtures are readable. */
const D = '_descriptor_21';

const array = (ops: string) => `context, partialProofData, [${ops}]`;

describe('the scanner survives the strings the generated code actually contains', () => {
  it('does not close a bracket that is inside a string literal', () => {
    // A type-error message in the vault's artifact holds unbalanced parens inside a string; a balanced
    // fixture would pass a scanner with no string handling, so the unbalanced case is asserted first.
    expect(spanEnd("f('a)b', second)", 1)).toBe(16);
    expect(spanEnd("f('a(b', second)", 1)).toBe(16);
    const text = "f('contract Acct[recordPayment(Bytes<32>)]', second)";
    expect(spanEnd(text, 1)).toBe(text.length);
    expect(topLevelStrings(text.slice(2, -1))).toEqual(['contract Acct[recordPayment(Bytes<32>)]']);
  });

  it('takes the LAST top-level string of an assert, not one nested in its expression', () => {
    expect(topLevelStrings("inner('not this'), 'the message'")).toEqual(['the message']);
  });

  it('blanks a NESTED call out of its parent, so the inner does not donate to the outer', () => {
    // The vault reads the callee address with a queryLedgerState nested inside
    // a crossContractCall argument list.
    const text = 'q(a, q(b, c), d)';
    const flat = callSpansFlat(text, 'q');
    expect(flat[0]!.replace(/\s+/g, ' ').trim()).toBe('a, , d');
    expect(flat[1]).toBe('b, c');
  });
});

describe('CONTRACT LEDGER ACCESS is read as contract ledger access', () => {
  it('a read: the state is on top and dup n=0 selects it', () => {
    const ops = `{ dup: { n: 0 } }, { idx: { cached: false, pushPath: false, path: [ { tag: 'value', value: { value: ${D}.toValue(10n), alignment: ${D}.alignment() } }] } }, { popeq: { cached: true } }`;
    expect(classifyQuery(array(ops), D)).toEqual({ root: 'contract', kind: 'reads', steps: [10] });
  });

  it('a Cell write: a leading push OF THE FIELD INDEX, then ins', () => {
    const ops = `{ push: { storage: false, value: newCell({ value: ${D}.toValue(5n) }) } }, { push: { storage: true, value: newCell({ value: other.toValue(x) }) } }, { ins: { cached: false, n: 1 } }`;
    expect(classifyQuery(array(ops), D)).toEqual({ root: 'contract', kind: 'writes', steps: [5] });
  });

  it('A MAP WRITE IS A WRITE, THOUGH IT ALSO WALKS IN', () => {
    // `ins` decides a write, not the absence of `idx`: a map write carries both.
    const ops = `{ idx: { cached: false, pushPath: true, path: [ { tag: 'value', value: { value: ${D}.toValue(2n) } }] } }, { push: { storage: true, value: newCell({}) } }, { ins: { cached: true, n: 1 } }`;
    expect(classifyQuery(array(ops), D)).toEqual({ root: 'contract', kind: 'writes', steps: [2] });
  });

  const step = (n: number) => `{ tag: 'value', value: { value: ${D}.toValue(${n}n), alignment: ${D}.alignment() } }`;
  const nested = [
    { name: 'early', path: [0, 0] },
    { name: 'late', path: [1, 4] }
  ];

  it('a nested read is placed at its whole path', () => {
    const ops = `{ dup: { n: 0 } }, { idx: { cached: false, pushPath: false, path: [ ${step(1)}, ${step(4)} ] } }, { popeq: { cached: true } }`;
    // RED WHEN: the first step alone is taken for the field.
    expect(queriesIn(`queryLedgerState(${array(ops)})`, D, nested, 'Fixture._x_0').reads).toEqual(['late']);
  });

  it('a nested cell write is placed across its idx and its key push', () => {
    const ops = `{ idx: { cached: false, pushPath: true, path: [ ${step(0)} ] } }, { push: { storage: false, value: newCell({ value: ${D}.toValue(0n) }) } }, { push: { storage: true, value: newCell({}) } }, { ins: { cached: false, n: 1 } }`;
    // RED WHEN: the steps stop at the idx, before the key push that ends the path.
    expect(queriesIn(`queryLedgerState(${array(ops)})`, D, nested, 'Fixture._x_0').writes).toEqual(['early']);
  });
});

describe('KERNEL ACCESS IS NOT READ AS A LEDGER FIELD — the trap this file exists for', () => {
  it('dup n=2 with no push is the kernel, though slot 0 is a real field index', () => {
    // _approvalNullifier_0 reading kernel.self(). Decoded as a field this is
    // `signers`, and the account really has a field 0.
    const ops = `{ dup: { n: 2 } }, { idx: { cached: true, pushPath: false, path: [ { tag: 'value', value: { value: ${D}.toValue(0n) } }] } }, { popeq: { cached: true } }`;
    expect(classifyQuery(array(ops), D)).toEqual({ root: 'kernel', kind: 'reads', slot: 0 });
  });

  it('dup n=3 AFTER ONE PUSHED VALUE is still the kernel', () => {
    // _unshieldedBalanceGt_0. The pushed value is not a field index, so the
    // contract state has moved one deeper and the selector counts past it.
    const ops = `{ push: { storage: false, value: newCell({ value: other.toValue(amount_0) }) } }, { dup: { n: 3 } }, { idx: { cached: true, path: [ { tag: 'value', value: { value: ${D}.toValue(5n) } }] } }`;
    expect(classifyQuery(array(ops), D)).toEqual({ root: 'kernel', kind: 'reads', slot: 5 });
  });

  it('swap n=0 with an ins is a KERNEL WRITE, not a write to field 1', () => {
    // From `_sendShielded_0` under `Vault.payout`: misread, it claims `payout` writes `notes` and `account`.
    const ops = `{ swap: { n: 0 } }, { idx: { cached: true, pushPath: true, path: [ { tag: 'value', value: { value: ${D}.toValue(1n) } }] } }, { push: { storage: false, value: newCell({}) } }, { ins: { cached: true, n: 2 } }, { swap: { n: 0 } }`;
    const got = classifyQuery(array(ops), D);
    expect(got.root).toBe('kernel');
    expect(got).not.toMatchObject({ root: 'contract' });
  });

  it('a push of a value one deeper still selects the CONTRACT at dup n=1', () => {
    // `dup n` counts past what has been pushed, so "n=0 means contract" would misread this.
    const ops = `{ push: { storage: false, value: newCell({ value: other.toValue(v) }) } }, { dup: { n: 1 } }, { idx: { path: [ { tag: 'value', value: { value: ${D}.toValue(4n) } }] } }`;
    expect(classifyQuery(array(ops), D)).toEqual({ root: 'contract', kind: 'reads', steps: [4] });
  });
});

describe('an unrecognised shape is a REFUSAL, not a default branch', () => {
  it('refuses rather than bucketing something it has not seen', () => {
    // A compiler change must stop the scan, not fall into whichever bucket a default branch picks.
    expect(() => classifyQuery(array(`{ neverSeen: { n: 7 } }, { popeq: {} }`), D)).toThrow(/does not recognise/);
    expect(() => classifyQuery(array(`{ neverSeen: { n: 7 } }`), D)).toThrow(/Nothing was emitted/);
  });
});

describe('the three refusals the header calls load-bearing actually refuse', () => {
  it('refuses when the field-index descriptor is not unique — or is absent', () => {
    // The descriptor's number differs between contracts; one taken from the wrong contract reads its
    // edges off the wrong constant and still emits a plausible table.
    const one = 'const _descriptor_9 = new __compactRuntime.CompactTypeUnsignedInteger(255n, 1);';
    expect(indexDescriptor(one)).toBe('_descriptor_9');
    expect(() => indexDescriptor('const _descriptor_9 = new __compactRuntime.CompactTypeBytes(32);')).toThrow(
      /exactly ONE/
    );
    expect(() => indexDescriptor(one + '\n' + one.replace('_9', '_12'))).toThrow(/found 2/);
  });

  it('refuses when the TWO compiler passes disagree about a field path', () => {
    // Agreement is not evidence that disagreement is caught, so this constructs one.
    const desc = '_descriptor_3';
    const step = (n: number) => `{ tag: 'value', value: { value: ${desc}.toValue(${n}n) } }`;
    const accessor = (name: string, path: readonly number[]) =>
      `${name}: { isEmpty() { return q(c, p, [{ dup: { n: 0 } }, { idx: { path: [${path.map(step).join(', ')}] } }]); } }`;
    const cell = (name: string, path: readonly number[]) =>
      `get ${name}() { return q(c, p, [{ dup: { n: 0 } }, { idx: { path: [${path.map(step).join(', ')}] } }]); }`;
    const moduleText = `export function ledger(x) { return { ${accessor('alpha', [0, 0])}, ${cell('beta', [1, 4])} }; }`;
    // RED WHEN: an accessor's path loses a step, or a getter's field is not read at all.
    expect(pathsFromLedgerFn(moduleText, desc)).toEqual(
      new Map([
        ['alpha', [0, 0]],
        ['beta', [1, 4]]
      ])
    );
    const stated = [
      { name: 'alpha', path: [0, 0] },
      { name: 'beta', path: [1, 3] },
      { name: 'gamma', path: [1, 5] }
    ];
    // RED WHEN: a field the two passes place apart, or one with no accessor, is not named.
    expect(fieldTablesDisagree(stated, moduleText, desc)).toEqual([
      'beta: contract-info says [1, 3], ledger() reads [1, 4]',
      'gamma: contract-info says [1, 5], ledger() reads nothing'
    ]);
  });

  it('refuses a field only ledger() reads, and two stated fields at one path or one inside the other', () => {
    const desc = '_descriptor_3';
    const step = (n: number) => `{ tag: 'value', value: { value: ${desc}.toValue(${n}n) } }`;
    const cell = (name: string, path: readonly number[]) =>
      `get ${name}() { return q(c, p, [{ dup: { n: 0 } }, { idx: { path: [${path.map(step).join(', ')}] } }]); }`;
    const fields: [string, number[]][] = [
      ['alpha', [0, 0]],
      ['beta', [0, 0]],
      ['gamma', [1]],
      ['delta', [1, 2]],
      ['omega', [2, 0]]
    ];
    const moduleText = `export function ledger(x) { return { ${fields.map(([n, at]) => cell(n, at)).join(', ')} }; }`;
    const stated = fields.slice(0, 4).map(([name, path]) => ({ name, path }));
    // RED WHEN: a field contract-info omits passes, or a shared or nested path is let through to be read as either field.
    expect(fieldTablesDisagree(stated, moduleText, desc)).toEqual([
      'omega: ledger() reads [2, 0], contract-info states no such field',
      'alpha [0, 0] and beta [0, 0] share a path',
      'gamma [1] and delta [1, 2] share a path'
    ]);
  });

  it('refuses an access it cannot place in the field table — the misattribution backstop', () => {
    const ops = `{ dup: { n: 0 } }, { idx: { path: [ { tag: 'value', value: { value: ${D}.toValue(9n) } }] } }`;
    const flat = (n: number) => Array.from({ length: n }, (_, i) => ({ name: `f${i}`, path: [i] }));
    // RED WHEN: a step past the field table is read as some field.
    expect(() => queriesIn(`queryLedgerState(${array(ops)})`, D, flat(4), 'Fixture._x_0')).toThrow(
      /Fixture\._x_0: no ledger field sits at \[9\]/u
    );
    expect(queriesIn(`queryLedgerState(${array(ops)})`, D, flat(12), 'Fixture._x_0').reads).toEqual(['f9']);
  });
});

describe('the real artifacts, read end to end', () => {
  it('decodes both contracts and cross-checks the field table against TWO compiler passes', async () => {
    // readContract throws when contract-info.json and the ledger() accessors disagree about any path.
    const account = await readContract(ROOT, ARTIFACTS[0]!);
    const vault = await readContract(ROOT, ARTIFACTS[1]!);
    expect(account.fields.map((f) => f.name)).toEqual([
      // Declaration order: a field added, moved or removed moves the paths the compiled contract reads.
      'signers',
      'movements',
      'vaultChanges',
      'threshold',
      'thresholds',
      'vaults',
      'signerLeaves',
      'retiredAt',
      'successor',
      'signerRoles',
      'proposals',
      'proposalState',
      'approvals',
      'approvalCounts',
      'uses',
      'removals',
      'predecessor',
      'payKeyEpochs',
      'openRuns',
      'helperGrants',
      'sealingKeys',
      'seatWraps',
      'brake',
      'brakePulls',
      'paying'
    ]);
    // Declaration order. The constructor writes the `reserved` maps and no circuit reads or writes them.
    expect(vault.fields.map((f) => f.name)).toEqual([
      'account',
      'notes',
      'payments',
      'reserved0',
      'nonceCommitment',
      'splitJournal',
      'copiesRoot',
      'copiesCount',
      'copiesLeft',
      'copiesWritten',
      'earlierSecrets',
      'copies',
      'reserved1',
      'reserved2',
      'reserved3',
      'reserved4',
      'reserved5',
      'reserved6',
      'retired',
      'converter',
      'deposits',
      'depositKeys',
      'secretRemovals'
    ]);
  });

  it('`Vault.payout` does NOT write the vault fields its stdlib touches in the kernel', async () => {
    const vault = await readContract(ROOT, ARTIFACTS[1]!);
    const payout = vault.circuits.find((c) => c.name === 'payout');
    expect(payout).toBeDefined();
    // The spent note's deposit record goes with it, so `deposits` never outgrows the live notes.
    expect(payout?.writes.map((w) => w.field).sort()).toEqual(['deposits', 'notes', 'payments']);
    // `account` is read and never written; the kernel writes are kept as kernel writes.
    expect(payout?.reads.map((r) => r.field).sort()).toEqual(['account', 'copiesWritten', 'nonceCommitment', 'notes']);
    expect(payout?.kernel.some((k) => k.kind === 'writes')).toBe(true);
  });

  it('the WITNESS closure runs through helpers — without it no circuit checks its caller', async () => {
    // The signer witnesses are read inside `_seat_0` and the rights witnesses inside `_grants_0`, so a
    // direct-only scan would report that nothing checks who is calling.
    const account = await readContract(ROOT, ARTIFACTS[0]!);
    const approve = account.circuits.find((c) => c.name === 'approve');
    expect(approve?.witnesses.map((w) => w.witness).sort()).toEqual([
      'localSecretKey',
      'runOpening',
      'signerBlinding',
      'signerPath',
      'signerRights',
      'signerScope'
    ]);
    expect(approve?.witnesses.every((w) => w.via.length > 0)).toBe(true);
    // And the cross-contract callees read no witness at all, by design.
    for (const name of [
      'approveVaultChange',
      'recordBatchFromVault',
      'recordPaymentFromVault',
      'vaultGovernance',
      'removalCount',
      'closeDeadProposal'
    ]) {
      expect(account.circuits.find((c) => c.name === name)?.witnesses).toEqual([]);
    }
  });

  it('the CROSS-CONTRACT calls are the eight the vault really makes', async () => {
    const vault = await readContract(ROOT, ARTIFACTS[1]!);
    const calls = vault.circuits.flatMap((c) => c.calls.map((x) => `${c.name} → ${x.circuit}`)).sort();
    expect(calls).toEqual([
      'batchPayout → recordBatchFromVault',
      'deposit → removalCount',
      'payout → recordPaymentFromVault',
      'payoutUnshielded → recordPaymentFromVault',
      'retire → vaultGovernance',
      'setConverter → vaultGovernance',
      'setNonceSecret → approveVaultChange',
      'splitNote → approveVaultChange'
    ]);
    const account = await readContract(ROOT, ARTIFACTS[0]!);
    expect(account.circuits.flatMap((c) => c.calls)).toEqual([]);
  });

  it('THE CONSTRUCTOR IS EXTRACTED — it writes fields no circuit writes', async () => {
    // The constructor's body is `initialState`, not `_<name>_<n>`, so a scan of circuits alone would
    // report that `Vault.account` has no writer.
    const vault = await readContract(ROOT, ARTIFACTS[1]!);
    expect(vault.ctor).not.toBeNull();
    expect(vault.ctor?.writes.map((w) => w.field).sort()).toEqual([
      'account',
      'converter',
      'copies',
      'copiesCount',
      'copiesLeft',
      'copiesRoot',
      'copiesWritten',
      'depositKeys',
      'deposits',
      'earlierSecrets',
      'nonceCommitment',
      'notes',
      'payments',
      'reserved0',
      'reserved1',
      'reserved2',
      'reserved3',
      'reserved4',
      'reserved5',
      'reserved6',
      'retired',
      'secretRemovals',
      'splitJournal'
    ]);
    // And no CIRCUIT writes `account`: only the constructor sets the vault's account.
    expect(vault.circuits.filter((c) => c.writes.some((w) => w.field === 'account'))).toEqual([]);
    // Its signature is read off its own type checks, not invented.
    const account = await readContract(ROOT, ARTIFACTS[0]!);
    // Read from the compiled artifact, so it goes red until `npm run compact:fast` has run.
    expect(account.ctor?.signature).toBe(
      'constructor(foundingLeaf: Bytes<32>, companyLabel: Bytes<32>, firstPayKeyCommitment: Bytes<32>)'
    );
    expect(account.ctor?.writes).toHaveLength(account.fields.length);
  });

  it("the helper chain printed is the contract's own route to the read, because it is a claim about the route", async () => {
    const account = await readContract(ROOT, ARTIFACTS[0]!);
    const approve = account.circuits.find((c) => c.name === 'approve');
    const signers = approve?.reads.find((r) => r.field === 'signers');
    // RED WHEN: the scan prints a route that is not the contract's: `approve` reaches the signers' root only
    // through `seat`, which opens the seat in `openedSeat`, where the read sits.
    expect(signers?.via).toEqual(['_seat_0', '_openedSeat_0']);
  });

  it('an assert carries its MESSAGE, not the first string in its expression', async () => {
    const account = await readContract(ROOT, ARTIFACTS[0]!);
    const setThreshold = account.circuits.find((c) => c.name === 'setThreshold');
    expect(setThreshold?.asserts.map((a) => a.message)).toContain('the threshold must be at least one');
    expect(setThreshold?.asserts.map((a) => a.message)).toContain('that proposal is not for this threshold');
    // Nothing that is not a message, and nothing empty.
    for (const a of setThreshold?.asserts ?? []) expect(a.message.length).toBeGreaterThan(0);
  });

  it('READS THE SAME NUMBER OF ASSERTS UNDER VITEST AS ON DISK', async () => {
    // `Function.prototype.toString()` differs by module loader, so the count is held equal both ways.
    const account = await readContract(ROOT, ARTIFACTS[0]!);
    const vault = await readContract(ROOT, ARTIFACTS[1]!);
    expect(account.circuits.reduce((n, c) => n + c.asserts.length, 0)).toBeGreaterThan(20);
    expect(vault.circuits.reduce((n, c) => n + c.asserts.length, 0)).toBeGreaterThan(5);
    // And the column earning its place: the vault's `deposit` has seven asserts, some reached through a helper.
    expect(vault.circuits.find((c) => c.name === 'deposit')?.asserts.map((a) => a.message)).toEqual([
      'a deposit of nothing is not a deposit',
      "this vault's secret has no deposit key, so it takes no private deposit until the signers set a new secret",
      "a signer has left since this vault's secret was made, so it takes no private deposit until the signers set a new one",
      "that coin's nonce is not one this vault's signers can make again, so it would be lost; make the deposit from the vault's current deposit key",
      'this vault has been retired, so it takes no more money',
      "this vault takes no money yet: the company's account has not adopted it and approved its first nonce secret",
      "this vault takes no money yet: not every signer's sealed copy of its secret is on the chain"
    ]);
    expect(vault.circuits.find((c) => c.name === 'depositUnshielded')?.asserts.length).toBeGreaterThan(0);
  });

  it('`maxval` KEEPS ITS DIGITS — JSON.parse rounds it, and a number printed must be the one the compiler wrote', async () => {
    // Parsed as a number, 18446744073709551615 comes back as 18446744073709552000.
    const account = await readContract(ROOT, ARTIFACTS[0]!);
    const sig = account.circuits.find((c) => c.name === 'setThreshold')?.signature ?? '';
    expect(sig).toContain('Uint<0..18446744073709551615>');
    expect(sig).not.toContain('18446744073709552000');
  });

  it('A KEY FACT REFUSES RATHER THAN GOING BLANK when the keys are absent', async () => {
    // An ordinary compile leaves no keys/, and a blank fact would read as "no verifier key" rather
    // than "nobody measured one here".
    const account = await readContract(ROOT, ARTIFACTS[0]!);
    const provable = account.circuits.filter((x) => !x.pure);
    expect(provable.length).toBeGreaterThan(5);
    for (const c of provable) {
      const k = account.keys.get(c.name);
      expect(k).toBeDefined();
      if (k && k.measured === false) {
        expect(k.why).toContain('keys');
      } else if (k && k.measured === true) {
        expect(k.bytes).toBeGreaterThan(0);
        expect(k.sha256).toMatch(HEX64);
      }
    }
  });

  it('AND A KEY FACT NAMES NO DOOR, because a fact nothing publishes may not name one', async () => {
    // A published document may not name an unpublished tool, nor quote a measurement most copies cannot take.
    // Read off a live scan, so restoring the field turns it red.
    const account = await readContract(ROOT, ARTIFACTS[0]!);
    const facts = [...account.keys.values()];
    expect(facts.length).toBeGreaterThan(5);
    for (const fact of facts) {
      expect(Object.keys(fact).sort()).toEqual(fact.measured ? ['bytes', 'measured', 'sha256'] : ['measured', 'why']);
    }
  });
});
