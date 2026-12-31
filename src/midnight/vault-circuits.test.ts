import { createConstructorContext } from '@midnight-ntwrk/compact-runtime';
import * as L from '@midnightntwrk/ledger-v9';
import { sha256 } from '@noble/hashes/sha2.js';
import { Contract as VaultContract, ledger as vaultLedger } from 'vaults-contracts/vault';
import { DEPLOYED_CIRCUITS, PLUGIN_CIRCUITS } from 'vaults-core/midnight/deferral.js';
import {
  accountCircuitsIn,
  circuitsNotThisBuilds,
  circuitsRefusal,
  startingLedgerFrom,
  vaultBornHeldRefusal,
  type VaultStartingLedger
} from 'vaults-core/midnight/vault-circuits.js';
import type { Committee } from 'vaults-core/midnight/vault-committee.js';
import { VAULT_CIRCUITS } from 'vaults-core/midnight/vault-contract.js';
import { keyFileAround, operationHolding } from 'vaults-core/testing/an-operation-holding.js';
import { describe, expect, it } from 'vitest';

const ACCOUNT = 'c0'.repeat(32);
const none = (): never => {
  throw new Error('none');
};

/** A vault's ledger as its compiled constructor makes it, read through its own compiled reader. */
const constructed = async (): Promise<ReturnType<typeof vaultLedger>> => {
  const { currentContractState } = await new VaultContract<object>({
    noteToSpend: none,
    nonceSecret: none
  }).initialState(createConstructorContext({}, '0'.repeat(64)), { bytes: Buffer.from(ACCOUNT, 'hex') });
  return vaultLedger(currentContractState.data);
};

/** The constructed ledger with one field read as `value`. */
const withField = <T extends object>(ledger: T, field: string, value: unknown): T =>
  new Proxy(ledger, { get: (t, k) => (k === field ? value : Reflect.get(t, k)) });

const vk = (n: number) => L.signatureVerifyingKey(L.signingKeyFromBip340(new Uint8Array(32).fill(n)));
const holders: Committee = { committee: [vk(1), vk(2)].sort((a, b) => (a.value < b.value ? -1 : 1)), threshold: 2 };
const KEY = keyFileAround('a vault circuit');
/* A deploy held by the company's committee from its first transaction, every circuit this build's, no money. */
const deployed = {
  maintenanceAuthority: { committee: holders.committee, threshold: holders.threshold, counter: 0n },
  operations: () => [...VAULT_CIRCUITS],
  operation: () => operationHolding(KEY)
};
const ZERO = '00'.repeat(32);
const fresh: VaultStartingLedger = {
  account: ACCOUNT,
  notes: 0n,
  payments: 0n,
  nonceCommitment: ZERO,
  copiesWritten: ZERO,
  splitJournal: 0n,
  secretCopies: 0n,
  deposits: 0n,
  reserved: 0n,
  retired: false,
  converterSet: false,
  started: false
};
const expecting = (start: VaultStartingLedger) => ({
  account: ACCOUNT,
  holders,
  verifierKeys: new Map(VAULT_CIRCUITS.map((c) => [c, KEY] as const)),
  startingLedgerOf: () => start
});
const WHAT = 'a vault this company holds';

describe("a new vault's ledger, read off every one of its fields", () => {
  it('reads the vault its compiled constructor makes as a new vault, every field unwritten', async () => {
    /* RED WHEN: a field of the final vault is left out of the reading, or read as written on a vault nobody touched. */
    expect(startingLedgerFrom(await constructed())).toEqual(fresh);
    expect(vaultBornHeldRefusal(deployed, expecting(fresh), WHAT)).toBeNull();
  });

  it("reads the vault's own retired mark and converter as the fields hold them", async () => {
    const ledger = await constructed();
    /* RED WHEN: the mark is not read off `retired`, or a converter off `converter`, so either reads as unset when set. */
    expect(startingLedgerFrom(withField(ledger, 'retired', true)).retired).toBe(true);
    expect(startingLedgerFrom(withField(ledger, 'converter', { bytes: new Uint8Array(32).fill(7) })).converterSet).toBe(
      true
    );
  });

  it('reads a vault as started only when the last secret whose copies were all written is the current one', async () => {
    const ledger = await constructed();
    const secret = new Uint8Array(32).fill(9);
    const current = withField(ledger, 'nonceCommitment', secret);
    /* RED WHEN: a vault takes money before every copy of its current secret is written, or not after. */
    expect(startingLedgerFrom(current).started).toBe(false);
    expect(startingLedgerFrom(withField(current, 'copiesWritten', secret)).started).toBe(true);
    expect(startingLedgerFrom(withField(current, 'copiesWritten', new Uint8Array(32).fill(8))).started).toBe(false);
  });

  it('refuses a deploy that starts with anything only the company or its payers write', () => {
    const written: [Partial<VaultStartingLedger>, RegExp][] = [
      [{ retired: true }, /starts marked retired/],
      [{ converterSet: true }, /starts with a converter set/],
      [{ deposits: 1n }, /notes, payments or deposits already written/],
      [{ notes: 1n }, /notes, payments or deposits already written/],
      [{ copiesWritten: '01'.repeat(32) }, /a secret, a sealed copy, a split or a reserved entry/],
      [{ secretCopies: 1n }, /a secret, a sealed copy, a split or a reserved entry/]
    ];
    for (const [field, why] of written) {
      /* RED WHEN: a deploy that wrote that field itself is read as a new vault. */
      expect(
        vaultBornHeldRefusal(deployed, expecting({ ...fresh, ...field }), WHAT),
        JSON.stringify(field, (_, v: unknown) => (typeof v === 'bigint' ? String(v) : v))
      ).toMatch(why);
    }
  });
});

describe('a vault an earlier build made, judged for the money it may take', () => {
  it('passes on any circuits this product published, and on no others', () => {
    const older = { ...deployed, operation: () => operationHolding(keyFileAround('a circuit of an earlier release')) };
    /* RED WHEN: a vault made before this release takes no more money. */
    expect(vaultBornHeldRefusal(older, { ...expecting(fresh), published: () => null }, WHAT)).toBeNull();
    /* RED WHEN: circuits this product never published take money because the caller allows earlier ones. */
    expect(vaultBornHeldRefusal(older, { ...expecting(fresh), published: () => 'none of ours' }, WHAT)).toMatch(
      /circuit is not the one this service's build compiled/
    );
    expect(vaultBornHeldRefusal(older, expecting(fresh), WHAT)).toMatch(/circuit is not the one/);
  });
});

describe('a vault judged by the digests a build carries, as a device judges it, and by the keys themselves', () => {
  const otherBuild = keyFileAround('a circuit of another build');
  const FEWER = VAULT_CIRCUITS.slice(1);
  const read = (state: unknown, start: Partial<VaultStartingLedger> = {}, published?: () => string | null) => {
    const wanted = { ...expecting({ ...fresh, ...start }), ...(published === undefined ? {} : { published }) };
    const verifierKeys = new Map(VAULT_CIRCUITS.map((c) => [c, sha256(KEY)] as const));
    return {
      byKeys: vaultBornHeldRefusal(state, wanted, WHAT),
      byDigests: vaultBornHeldRefusal(state, { ...wanted, verifierKeys, digest: sha256 }, WHAT)
    };
  };
  it.each<[string, ReturnType<typeof read>, RegExp | null]>([
    ['this build, this company', read(deployed), null],
    ['another build', read({ ...deployed, operation: () => operationHolding(otherBuild) }), /is not the one/],
    [
      'one circuit of another build',
      read({ ...deployed, operation: (n: string) => operationHolding(n === 'retire' ? otherBuild : KEY) }),
      /its 'retire' circuit is not the one/
    ],
    [
      'a build this product published',
      read({ ...deployed, operation: () => operationHolding(otherBuild) }, {}, () => null),
      null
    ],
    [
      "another company's vault",
      read(deployed, { account: 'd0'.repeat(32) }),
      /pinned to a different company's account/
    ],
    ['a circuit missing', read({ ...deployed, operations: () => [...FEWER] }), /circuits other than the vault's own/],
    ['a circuit added', read({ ...deployed, operations: () => [...VAULT_CIRCUITS, 'more'] }), /circuits other than/],
    [
      'a second key in the other slot',
      read({ ...deployed, operation: () => operationHolding(keyFileAround('a key nobody compiled', 'older'), KEY) }),
      /is not the one/
    ],
    ['a circuit with no key', read({ ...deployed, operation: () => ({ verifierKey: KEY }) }), /is not the one/],
    [
      'a state with no circuits to read',
      read({
        ...deployed,
        operations: () => {
          throw new Error('no');
        }
      }),
      /cannot be read/
    ],
    [
      'held by others',
      read({ ...deployed, maintenanceAuthority: { committee: [vk(3)], threshold: 1, counter: 0n } }),
      /held by other keys/
    ]
  ])('answers the same in the same words for %s', (_what, { byKeys, byDigests }, why) => {
    /* RED WHEN: a device that holds no key file judges a vault otherwise than one that does. */
    expect(byDigests).toBe(byKeys);
    if (why === null) expect(byKeys).toBeNull();
    else expect(byKeys).toMatch(why);
  });

  it('refuses every vault when the build carries no digest of a circuit', () => {
    const verifierKeys = new Map(FEWER.map((c) => [c, sha256(KEY)] as const));
    /* RED WHEN: a circuit nobody can check is passed over. */
    expect(vaultBornHeldRefusal(deployed, { ...expecting(fresh), verifierKeys, digest: sha256 }, WHAT)).toMatch(
      new RegExp(`its '${VAULT_CIRCUITS[0]}' circuit is not the one`, 'u')
    );
  });
});

describe('a vault circuit that hides a second key in its other slot', () => {
  const HIDDEN = keyFileAround('a key nobody compiled', 'older');
  const hiding = (circuit: string) => ({
    ...deployed,
    operation: (name: string) => (name === circuit ? operationHolding(HIDDEN, KEY) : operationHolding(KEY))
  });
  const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');

  it('is refused over bytes, as the service reads a deploy, and over digests, as a device reads the chain, and named', () => {
    /* RED WHEN: a vault's circuits are judged by the one key the ledger's own reading shows, so the other slot pays out unchecked. */
    expect(vaultBornHeldRefusal(hiding('payout'), expecting(fresh), WHAT)).toMatch(
      /its 'payout' circuit is not the one this service's build compiled/
    );
    const digests = Object.fromEntries(VAULT_CIRCUITS.map((c) => [c, hex(sha256(KEY))]));
    expect(circuitsNotThisBuilds(deployed, digests, sha256, 'no', "the vault's")).toBeNull();
    expect(circuitsNotThisBuilds(hiding('deposit'), digests, sha256, 'no', "the vault's")).toMatchObject({
      circuit: 'deposit'
    });
    /* A circuit whose keys cannot be read is refused and named, never passed. */
    const unreadable = {
      ...deployed,
      operation: (name: string) => (name === 'payout' ? { verifierKey: KEY } : operationHolding(KEY))
    };
    expect(circuitsNotThisBuilds(unreadable, digests, sha256, 'no', "the vault's")).toMatchObject({
      circuit: 'payout'
    });
  });
});

describe('a company account, with its plug-ins off and on', () => {
  const keyOf = (circuit: string) => keyFileAround(`the key of ${circuit}`);
  const holding = (circuits: readonly string[], keyFor = keyOf): L.ContractState => {
    const state = new L.ContractState();
    for (const c of circuits) state.setOperation(c, operationHolding(keyFor(c)));
    return state;
  };
  const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');
  /* As a build pins them: every compiled circuit, the plug-ins included. */
  const pinned = Object.fromEntries([...DEPLOYED_CIRCUITS, ...PLUGIN_CIRCUITS].map((c) => [c, hex(sha256(keyOf(c)))]));
  const keys = new Map([...DEPLOYED_CIRCUITS, ...PLUGIN_CIRCUITS].map((c) => [c, keyOf(c)]));
  const device = (state: L.ContractState) =>
    circuitsNotThisBuilds(state, pinned, sha256, 'no', "the account's", accountCircuitsIn(state));
  const service = (state: L.ContractState) =>
    circuitsRefusal(state, keys, 'no', accountCircuitsIn(state, DEPLOYED_CIRCUITS), "the account's");

  it('is accepted holding exactly its creation steps, or those and all three plug-ins', () => {
    /* RED WHEN: a device or the service judges an account against every compiled circuit, refusing every company created
       without plug-ins, or against the creation steps alone, refusing every company that turned them on. */
    for (const circuits of [DEPLOYED_CIRCUITS, [...DEPLOYED_CIRCUITS, ...PLUGIN_CIRCUITS]]) {
      expect(device(holding(circuits))).toBeNull();
      expect(service(holding(circuits))).toBeNull();
    }
  });

  it('is refused holding some plug-ins and not all, or a plug-in this build did not compile', () => {
    const part = holding([...DEPLOYED_CIRCUITS, PLUGIN_CIRCUITS[0]!]);
    /* RED WHEN: a company holding part of the plug-ins passes as one holding none or all. */
    expect(device(part)?.why).toMatch(/circuits other than the account's own/);
    expect(service(part)).toMatch(/circuits other than the account's own/);
    const swapped = holding([...DEPLOYED_CIRCUITS, ...PLUGIN_CIRCUITS], (c) =>
      c === PLUGIN_CIRCUITS[1] ? keyFileAround('another key') : keyOf(c)
    );
    /* RED WHEN: a plug-in's key goes unchecked once plug-ins are on. */
    expect(device(swapped)).toMatchObject({ circuit: PLUGIN_CIRCUITS[1] });
    expect(service(swapped)).toMatch(new RegExp(`'${PLUGIN_CIRCUITS[1]}' circuit is not the one`));
  });
});
