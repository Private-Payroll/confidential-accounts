/** The hand-built vault deploy: a vault deployed under a committee stores no signing key anywhere. */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { ACCOUNT, CHOSEN, KEY_OF, VAULT_A, world } from './a-vault-world-on-a-fake-sdk.test-support.js';
import type { VaultContractStateLike, VaultDeployPrimitives } from './vault-contract.js';

const {
  VAULT_CIRCUITS,
  addressVaultPrivateState,
  requireVaultMaintenanceAuthority,
  deployVaultContract,
  requireHandBuiltVaultAuthority,
  vaultDeployCustody,
  buildVaultDeployState,
  submitHandBuiltVaultDeployTx
} = await import('./vault-contract.js');

/** The SDK package whose signing-key writes the hand-built path must never reach. */
const CONTRACTS = '@midnightntwrk/midnight-js-contracts';

/** The sha256 of the installed SDK file whose signing-key writes, and the deploy and submit paths, were last read. */
const READ_SDK_SHA256 = 'fb7681416035440f4b2be44fe9c9204904acef96c7a8a6a7bc22eddd34252cfb';

const isRecord = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null;

/** The value at `path` in the JSON file at `url`, or undefined where the file holds none. */
const jsonAt = (url: URL, ...path: string[]): unknown => {
  let at: unknown = JSON.parse(readFileSync(url, 'utf8'));
  for (const key of path) at = isRecord(at) ? at[key] : undefined;
  return at;
};

/** Every line of `source` that names the signing-key write, trimmed: blind to enclosing form, spacing and destructuring. */
const mentions = (source: string): string[] =>
  source
    .split('\n')
    .filter((l) => /\bsetSigningKey\b/.test(l))
    .map((l) => l.trim());

/** The parts a fake `Transaction.fromParts` was built from. */
const partsOf = (tx: unknown): unknown[] =>
  typeof tx === 'object' && tx !== null && 'parts' in tx && Array.isArray(tx.parts) ? tx.parts : [];

// Every "no key was stored" assertion below is paired with one driving the same function and store with a single key
// and watching a key land, so a green pair proves the store is reachable and the committee is what empties it.
describe('the hand-built vault deploy, and the second custody surface', () => {
  const ACCOUNT_PIN = ACCOUNT;

  /** `JSON.stringify` that renders bigints, for sweeps asking whether a value reached any field of a result. */
  const everything = (v: unknown): string =>
    JSON.stringify(v, (_k, x: unknown) => (typeof x === 'bigint' ? `${x}n` : x)) ?? '';

  /** A committee of three verifying keys. Not signing keys, and not real ones. */
  const COMMITTEE = {
    kind: 'committee' as const,
    committee: [
      { tag: 'schnorr', value: 'placeholder-verifying-key-one' },
      { tag: 'schnorr', value: 'placeholder-verifying-key-two' },
      { tag: 'schnorr', value: 'placeholder-verifying-key-three' }
    ],
    threshold: 2
  };

  /** The runtime's contract state: operations cannot be removed, and its bytes carry the authority the address is from. */
  class FakeContractState implements VaultContractStateLike {
    data: unknown = null;
    maintenanceAuthority: unknown = null;
    private ops = new Map<string, object>();
    operations(): string[] {
      return [...this.ops.keys()];
    }
    operation(name: string): object | undefined {
      return this.ops.get(name);
    }
    setOperation(name: string, op: unknown): void {
      if (typeof op === 'object' && op !== null) this.ops.set(name, op);
    }
    serialize(): Uint8Array {
      return new TextEncoder().encode(
        JSON.stringify(
          { data: this.data, authority: this.maintenanceAuthority, ops: [...this.ops.keys()].sort() },
          (_k, v: unknown) => (typeof v === 'bigint' ? `${v}n` : v)
        )
      );
    }
  }

  class FakeAuthority {
    constructor(
      public committee: unknown[],
      public threshold: number,
      public counter?: bigint
    ) {}
  }

  /** The deploy's primitives, injected, each recording what the path did rather than what it returned. */
  const primitives = () => {
    const seen = {
      authorities: [] as FakeAuthority[],
      serialized: [] as string[],
      intents: [] as { ttl: unknown; deploy: unknown; returned: unknown }[],
      ledgerReads: 0
    };
    const prims: VaultDeployPrimitives = {
      ContractState: FakeContractState,
      ContractMaintenanceAuthority: class extends FakeAuthority {
        constructor(c: unknown[], t: number, n?: bigint) {
          super(c, t, n);
          seen.authorities.push(this);
        }
      },
      ContractDeploy: class {
        address: string;
        constructor(public state: unknown) {
          // The address is derived from the state, so a different authority is a different address, as on the chain.
          const text = typeof state === 'string' ? state : JSON.stringify(state);
          let h = 0n;
          for (const ch of text) h = (h * 31n + BigInt(ch.codePointAt(0)!)) % (1n << 64n);
          this.address = h.toString(16).padStart(64, '0');
        }
      },
      Intent: {
        new: (ttl: unknown) => {
          const intent = {
            ttl,
            addDeploy(deploy: unknown) {
              seen.intents.push({ ttl, deploy, returned: intent });
              return intent;
            }
          };
          return intent;
        }
      },
      Transaction: { fromParts: (...parts: unknown[]) => ({ parts }) },
      ttlOneHour: () => 'ttl-one-hour',
      deserializeContractState: (bytes: Uint8Array) => {
        const text = new TextDecoder().decode(bytes);
        seen.serialized.push(text);
        return text;
      },
      sealUnproven: (tx: unknown) => tx,
      SucceedEntirely: 'SucceedEntirely',
      readVaultLedger: (data: unknown) => {
        seen.ledgerReads += 1;
        if (data === 'unreadable') throw new Error('the artefact could not read this state');
        const account = typeof data === 'object' && data !== null && 'account' in data ? data.account : undefined;
        return { account: { bytes: Uint8Array.from(Buffer.from(String(account), 'hex')) } };
      }
    };
    return { prims, seen };
  };

  /** A constructed vault state married to `account` (the pin by default), carrying `ops` (the vault's own list). */
  const constructedVault = (opts: { ops?: string[]; keyless?: string; account?: string } = {}) => {
    const st = new FakeContractState();
    st.data = { account: opts.account ?? ACCOUNT_PIN };
    st.maintenanceAuthority = new FakeAuthority([{ tag: 'schnorr', value: 'placeholder-runtime-built' }], 1, 0n);
    for (const name of opts.ops ?? [...VAULT_CIRCUITS]) {
      st.setOperation(name, name === opts.keyless ? {} : { verifierKey: KEY_OF(name) });
    }
    return st;
  };

  /** A world whose fake constructor produces a real-shaped vault state. */
  const handBuiltWorld = (
    opts: { ops?: string[]; keyless?: string; account?: string; newCoins?: unknown[]; unprovenTx?: unknown } = {}
  ) => {
    const w = world();
    const h = w.providers.__harness;
    h.newCoins = opts.newCoins ?? [];
    h.unprovenTx = opts.unprovenTx ?? {};
    h.constructedState = () => constructedVault(opts);
    return w;
  };

  /** The constructor's own state, as `buildVaultDeployState` is handed it. */
  const constructedForBuild = () => {
    const st = new FakeContractState();
    st.data = { account: ACCOUNT_PIN };
    st.maintenanceAuthority = new FakeAuthority([], 1, 0n);
    for (const name of VAULT_CIRCUITS) st.setOperation(name, { verifierKey: KEY_OF(name) });
    return st;
  };

  const NO_OFFER = { newCoins: 0, guaranteed: undefined, fallible: undefined };

  it('a committee deploy stores no signing key, anywhere', async () => {
    const { providers, provider } = handBuiltWorld();
    const { prims } = primitives();

    const out = await submitHandBuiltVaultDeployTx(
      providers,
      { compiledContract: {}, accountAddress: ACCOUNT_PIN, maintenanceAuthority: COMMITTEE },
      prims
    );

    // RED WHEN the path writes the signing key by any route: the store records every access by name.
    expect(provider.trace.filter((l: string) => l.startsWith('setSigningKey'))).toEqual([]);
    expect(provider.signingKeys.size).toBe(0);

    expect(out.custody.storesSigningKey).toBe(false);
    expect(out.custody.keyCopies).toBe(0);
  });

  it('the negative control: the same function, the same provider, a single key, and one lands', async () => {
    // Without this the assertion above is green against a store that might simply be unreachable.
    const { providers, provider } = handBuiltWorld();
    const { prims } = primitives();

    const out = await submitHandBuiltVaultDeployTx(
      providers,
      { compiledContract: {}, accountAddress: ACCOUNT_PIN, maintenanceAuthority: CHOSEN },
      prims
    );

    expect(provider.trace.filter((l: string) => l.startsWith('setSigningKey'))).toEqual([
      `setSigningKey ${out.contractAddress}`
    ]);
    expect(provider.signingKeys.size).toBe(1);
    expect(provider.signingKeys.get(out.contractAddress)).toEqual(CHOSEN.signingKey);
    expect(out.custody.storesSigningKey).toBe(true);
    expect(out.custody.keyCopies).toBe(2);
  });

  it('the SDK path stores one and the hand-built committee path stores none, in one process', async () => {
    const sdk = handBuiltWorld();
    await deployVaultContract(sdk.providers, {
      compiledContract: {},
      accountAddress: ACCOUNT_PIN,
      maintenanceAuthority: CHOSEN
    });
    expect(sdk.provider.signingKeys.size).toBe(1);

    const hand = handBuiltWorld();
    const { prims } = primitives();
    await submitHandBuiltVaultDeployTx(
      hand.providers,
      { compiledContract: {}, accountAddress: ACCOUNT_PIN, maintenanceAuthority: COMMITTEE },
      prims
    );
    expect(hand.provider.signingKeys.size).toBe(0);
  });

  it("reaches neither deployContract nor findDeployedContract, which are two of the SDK's three writers", async () => {
    const { providers } = handBuiltWorld();
    const { prims } = primitives();
    await submitHandBuiltVaultDeployTx(
      providers,
      { compiledContract: {}, accountAddress: ACCOUNT_PIN, maintenanceAuthority: COMMITTEE },
      prims
    );
    expect(providers.__harness.deployCalls).toEqual([]);
    expect(providers.__harness.findDeployedContractCalls).toEqual([]);
    expect(providers.__harness.unprovenCalls.length).toBe(1);
    expect(providers.__harness.submitted.length).toBe(1);
  });

  it('passes no signingKey to the constructor under a committee, so nothing is sampled from one', async () => {
    const { providers } = handBuiltWorld();
    const { prims } = primitives();
    await submitHandBuiltVaultDeployTx(
      providers,
      { compiledContract: {}, accountAddress: ACCOUNT_PIN, maintenanceAuthority: COMMITTEE },
      prims
    );
    expect('signingKey' in providers.__harness.unprovenCalls[0]!).toBe(false);
    // Under a single key it is passed, or the SDK's own deploy options would sample one.
    const single = handBuiltWorld();
    await submitHandBuiltVaultDeployTx(
      single.providers,
      { compiledContract: {}, accountAddress: ACCOUNT_PIN, maintenanceAuthority: CHOSEN },
      primitives().prims
    );
    expect(single.providers.__harness.unprovenCalls[0]!.signingKey).toEqual(CHOSEN.signingKey);
  });

  it('the committee reaches the state the address is derived from, not just the report', async () => {
    // The authority is inside the serialized state, so a different committee is a different address.
    const a = handBuiltWorld();
    const pa = primitives();
    const outA = await submitHandBuiltVaultDeployTx(
      a.providers,
      { compiledContract: {}, accountAddress: ACCOUNT_PIN, maintenanceAuthority: COMMITTEE },
      pa.prims
    );
    expect(pa.seen.authorities[0]!.committee).toEqual(COMMITTEE.committee);
    expect(pa.seen.authorities[0]!.threshold).toBe(2);
    expect(pa.seen.authorities[0]!.counter).toBe(0n);
    expect(pa.seen.serialized[0]).toContain('placeholder-verifying-key-two');

    const b = handBuiltWorld();
    const outB = await submitHandBuiltVaultDeployTx(
      b.providers,
      {
        compiledContract: {},
        accountAddress: ACCOUNT_PIN,
        maintenanceAuthority: { ...COMMITTEE, threshold: 3 }
      },
      primitives().prims
    );
    expect(outB.contractAddress).not.toBe(outA.contractAddress);
  });

  it('dependency 1: a constructor map missing a circuit refuses before anything is submitted', async () => {
    const { providers } = handBuiltWorld({ ops: [...VAULT_CIRCUITS].filter((c) => c !== 'payout') });
    const failure = await submitHandBuiltVaultDeployTx(
      providers,
      { compiledContract: {}, accountAddress: ACCOUNT_PIN, maintenanceAuthority: COMMITTEE },
      primitives().prims
    ).then(
      () => null,
      (e: Error) => e
    );

    expect(failure!.message).toMatch(/^the compiled vault does not carry/);
    expect(failure!.message).toContain('payout');
    // Nothing was submitted, so no fee was spent on a vault money could never leave.
    expect(providers.__harness.submitted).toEqual([]);
  });

  it('dependency 1: an extra circuit refuses too, and it is not a vault', async () => {
    const { providers } = handBuiltWorld({ ops: [...VAULT_CIRCUITS, 'recordPaymentFromVault'] });
    const failure = await submitHandBuiltVaultDeployTx(
      providers,
      { compiledContract: {}, accountAddress: ACCOUNT_PIN, maintenanceAuthority: COMMITTEE },
      primitives().prims
    ).then(
      () => null,
      (e: Error) => e
    );
    expect(failure!.message).toMatch(/THIS IS AN ACCOUNT, NOT A VAULT/);
    expect(providers.__harness.submitted).toEqual([]);
  });

  it('dependency 1: a circuit with no verifier key refuses, naming what rebuilds them', async () => {
    const { providers } = handBuiltWorld({ keyless: 'splitNote' });
    const failure = await submitHandBuiltVaultDeployTx(
      providers,
      { compiledContract: {}, accountAddress: ACCOUNT_PIN, maintenanceAuthority: COMMITTEE },
      primitives().prims
    ).then(
      () => null,
      (e: Error) => e
    );
    expect(failure!.message).toContain('splitNote');
    expect(failure!.message).toContain('compile step');
    expect(failure!.message).toContain('unmeasurable');
    expect(providers.__harness.submitted).toEqual([]);
  });

  it("dependency 2: the refusal is the vault's, and it names the vault's own list", async () => {
    // The account's circuit check knows only the account's names; a vault driven through it would refuse with those.
    const { providers } = handBuiltWorld({ ops: ['deposit'] });
    const failure = await submitHandBuiltVaultDeployTx(
      providers,
      { compiledContract: {}, accountAddress: ACCOUNT_PIN, maintenanceAuthority: COMMITTEE },
      primitives().prims
    ).then(
      () => null,
      (e: Error) => e
    );
    for (const c of VAULT_CIRCUITS) expect(failure!.message).toContain(c);
    expect(failure!.message).not.toContain('setVaultThreshold');
  });

  it('dependency 3: a state married to a different account refuses, and does not print either address', async () => {
    const { providers } = handBuiltWorld({ account: VAULT_A });
    const failure = await submitHandBuiltVaultDeployTx(
      providers,
      { compiledContract: {}, accountAddress: ACCOUNT_PIN, maintenanceAuthority: COMMITTEE },
      primitives().prims
    ).then(
      () => null,
      (e: Error) => e
    );

    expect(failure!.message).toMatch(/married to a DIFFERENT account/);
    expect(failure!.message).toContain('can never be redirected');
    // No address reaches a message: a shielded output sent to a vault with no deposit call is money nobody can spend.
    expect(failure!.message).not.toContain(ACCOUNT_PIN);
    expect(failure!.message).not.toContain(VAULT_A);
    expect(providers.__harness.submitted).toEqual([]);
  });

  it('dependency 3: an unreadable state refuses rather than proceeding', async () => {
    const { providers } = handBuiltWorld();
    const h = providers.__harness;
    const inner = h.constructedState;
    h.constructedState = () => {
      const st = inner();
      if (st instanceof FakeContractState) st.data = 'unreadable';
      return st;
    };

    const failure = await submitHandBuiltVaultDeployTx(
      providers,
      { compiledContract: {}, accountAddress: ACCOUNT_PIN, maintenanceAuthority: COMMITTEE },
      primitives().prims
    ).then(
      () => null,
      (e: Error) => e
    );

    expect(failure!.message).toMatch(/could not be read back/);
    expect(failure!.message).toContain('Nothing has been spent');
    expect(providers.__harness.submitted).toEqual([]);
  });

  it('dependency 4: nothing is written to the private-state store, for either authority', async () => {
    for (const authority of [COMMITTEE, CHOSEN]) {
      const { providers, provider } = handBuiltWorld();
      await submitHandBuiltVaultDeployTx(
        providers,
        { compiledContract: {}, accountAddress: ACCOUNT_PIN, maintenanceAuthority: authority },
        primitives().prims
      );
      // The account's path writes one unconditionally; a vault driven through it would write under a shared key.
      expect(provider.trace.filter((l: string) => l.startsWith('set '))).toEqual([]);
      expect(provider.trace.filter((l: string) => l.startsWith('get '))).toEqual([]);
      expect(provider.store.size).toBe(0);
      expect('privateStateId' in providers.__harness.unprovenCalls[0]!).toBe(false);
    }
  });

  it('the hand-built deploy opens no private state for the vault it deployed', async () => {
    // RED WHEN the deploy addresses, reads or writes the private state store for the vault.
    const { providers, provider } = handBuiltWorld();

    const out = await submitHandBuiltVaultDeployTx(
      providers,
      { compiledContract: {}, accountAddress: ACCOUNT_PIN, maintenanceAuthority: COMMITTEE },
      primitives().prims
    );

    expect(out.contractAddress).toBeTruthy();
    expect(provider.trace).toEqual([]);
  });

  it('dependency 5: an empty address refuses rather than sharing a prefix', () => {
    // addressVaultPrivateState is the rule, which is why the hand-built path calls it rather than addressing raw.
    expect(() => addressVaultPrivateState({ privateStateProvider: {} }, '')).toThrow(
      /refusing to address a vault's private state by an empty address/
    );
  });

  it('dependency 6: initialContractState is returned, so nothing throws after submission', async () => {
    const { providers } = handBuiltWorld();
    const out = await submitHandBuiltVaultDeployTx(
      providers,
      { compiledContract: {}, accountAddress: ACCOUNT_PIN, maintenanceAuthority: COMMITTEE },
      primitives().prims
    );
    // A caller that reads the state's operations after submission would otherwise throw at the one point an address
    // deployed and not written down is money nobody can reach.
    const state = out.deployTxData.public.initialContractState;
    expect(state).toBeInstanceOf(FakeContractState);
    const operations = state instanceof FakeContractState ? state.operations() : [];
    expect([...operations].sort()).toEqual([...VAULT_CIRCUITS]);
    expect(out.circuits).toEqual([...VAULT_CIRCUITS]);
    expect(out.contractAddress).toEqual(expect.any(String));
    expect(out.contractAddress.length).toBeGreaterThan(0);
  });

  it('dependency 7: a constructor that produced coins refuses, and the message is about the vault', async () => {
    const { providers } = handBuiltWorld({ newCoins: [{ value: 1n }] });
    const failure = await submitHandBuiltVaultDeployTx(
      providers,
      { compiledContract: {}, accountAddress: ACCOUNT_PIN, maintenanceAuthority: COMMITTEE },
      primitives().prims
    ).then(
      () => null,
      (e: Error) => e
    );

    expect(failure!.message).toContain('VAULT');
    expect(failure!.message).toContain("Vault.compact's constructor writes");
    // The account's guard says the same of the account's constructor; a guard describing the wrong contract is not
    // acted on.
    expect(failure!.message).not.toContain('account constructor has never minted');
    expect(providers.__harness.submitted).toEqual([]);
  });

  it('dependency 7: an offer on either slot refuses too, not only minted coins', async () => {
    for (const tx of [{ guaranteedOffer: {} }, { fallibleOffer: {} }]) {
      const { providers } = handBuiltWorld({ unprovenTx: tx });
      const failure = await submitHandBuiltVaultDeployTx(
        providers,
        { compiledContract: {}, accountAddress: ACCOUNT_PIN, maintenanceAuthority: COMMITTEE },
        primitives().prims
      ).then(
        () => null,
        (e: Error) => e
      );
      expect(failure!.message).toMatch(/does not carry offers/);
    }
  });

  it('dependency 8: unmaintainable is refused for a vault, by name and with the reason', () => {
    const refusal = () => requireHandBuiltVaultAuthority({ kind: 'unmaintainable' });
    expect(refusal).toThrow(/cannot be deployed unmaintainable/);
    expect(refusal).toThrow('permanently insolvent');
    // The reason, not a citation: an operator can act on a reason.
    expect(refusal).toThrow('recoverable grief');
    expect(refusal).toThrow('irrecoverable loss');
  });

  it('dependency 8: a committee is accepted here and is still refused on the SDK path', () => {
    // The SDK path deploys through deployContract, which can express one key: a committee there would be recorded
    // and not carried.
    expect(requireHandBuiltVaultAuthority(COMMITTEE)).toEqual(COMMITTEE);
    expect(() => requireVaultMaintenanceAuthority(COMMITTEE)).toThrow(
      /a vault cannot be deployed with a "committee" maintenance authority/
    );
  });

  it("dependency 8: the SDK path's refusal names the hand-built path as the way out", () => {
    // A committee deploys through the hand-built path, so the refusal must not claim there is no way out.
    const refusal = () => requireVaultMaintenanceAuthority(COMMITTEE);
    expect(refusal).toThrow('submitHandBuiltVaultDeployTx');
    expect(refusal).not.toThrow('it is not taken here');
  });

  it('vaultDeployCustody answers the custody question for both choices, by name', () => {
    const committee = vaultDeployCustody(COMMITTEE);
    expect(committee.storesSigningKey).toBe(false);
    expect(committee.keyCopies).toBe(0);
    expect(committee.where.join(' ')).toMatch(/nowhere/);

    const single = vaultDeployCustody(CHOSEN);
    expect(single.storesSigningKey).toBe(true);
    // Two: the 0600 file the authority door wrote, and the level store, which nobody chose.
    expect(single.keyCopies).toBe(2);
    expect(single.where.length).toBe(2);
    expect(single.where.join(' ')).toContain('0600');
    expect(single.where.join(' ')).toContain('private-state store');
  });

  it('vaultDeployCustody carries no key material, for either choice', () => {
    // A report is a plaintext home for anything put in it: this describes places, never keys.
    const text = JSON.stringify([vaultDeployCustody(COMMITTEE), vaultDeployCustody(CHOSEN)]);
    expect(text).not.toContain(CHOSEN.signingKey.value);
    for (const k of COMMITTEE.committee) expect(text).not.toContain(k.value);
  });

  it('the SDK writes the signing key at exactly seven sites, none of them on the hand-built path', () => {
    // Every other test here drives a fake of the SDK; this reads the installed one, so an update that moves a
    // signing-key write onto this path is caught here and nowhere else.
    const pinned = jsonAt(new URL('../../package.json', import.meta.url), 'dependencies', CONTRACTS);
    const installed = jsonAt(new URL(`../../node_modules/${CONTRACTS}/package.json`, import.meta.url), 'version');
    // RED WHEN the installed SDK is not the one the manifest pins.
    expect(installed).toBe(pinned);

    const sdk = readFileSync(new URL(`../../node_modules/${CONTRACTS}/dist/index.js`, import.meta.url), 'utf8');
    // RED WHEN any byte of the SDK's deploy code changes, a same-named update included.
    expect(
      createHash('sha256').update(sdk).digest('hex'),
      `${CONTRACTS} ${String(installed)} is not the file last read: check that createUnprovenDeployTx and submitTx ` +
        'still reach none of the seven writes below, then record its sha256 here'
    ).toBe(READ_SDK_SHA256);
    // RED WHEN any write of the slot moves, changes, goes or gains a sibling. The SDK's error messages also name the
    // method, and are not writes. None of these is reached by createUnprovenDeployTx or submitTx.
    expect(
      mentions(sdk).filter((l) => l.startsWith('await ')),
      `the signing-key writes of ${CONTRACTS} ${String(installed)}`
    ).toEqual([
      'await privateStateProvider.setSigningKey(options.contractAddress, options.signingKey);',
      'await privateStateProvider.setSigningKey(options.contractAddress, freshSigningKey);',
      'await privateStateProvider.setSigningKey(contractAddress, entry);',
      'await providers.privateStateProvider.setSigningKey(deploy.contractAddress, signingKey);',
      'await providers.privateStateProvider.setSigningKey(contractAddress, newSigningKey);',
      'await providers.privateStateProvider.setSigningKey(contractAddress, newAuthority);',
      'await providers.privateStateProvider.setSigningKey(unprovenDeployTxData.public.contractAddress, unprovenDeployTxData.private.signingKey);'
    ]);
  });

  it('the mention-pin sees all four shapes it must catch, so it is not vacuous', () => {
    // Each shape is a writer that inferring the enclosing function from line-start text would miss.
    // 1. A class method.
    expect(
      mentions(
        [
          'class SigningKeyStore {',
          '  async put(p, a, k) { await p.privateStateProvider.setSigningKey(a, k); }',
          '}'
        ].join('\n')
      )
    ).toEqual(['async put(p, a, k) { await p.privateStateProvider.setSigningKey(a, k); }']);

    // 2. A `var` arrow.
    expect(
      mentions('var store = async (p, a, k) => { await p.privateStateProvider.setSigningKey(a, k); };')
    ).toHaveLength(1);

    // 3. A space before the parenthesis.
    expect(mentions('    await providers.privateStateProvider.setSigningKey (a, b);')).toEqual([
      'await providers.privateStateProvider.setSigningKey (a, b);'
    ]);

    // 4. Destructured, so there is no dot before the name at the call.
    expect(
      mentions(['const { setSigningKey } = providers.privateStateProvider;', 'await setSigningKey(a, b);'].join('\n'))
    ).toHaveLength(2);

    // A source with no mention is empty, and a near-miss identifier is not a mention.
    expect(mentions('const x = 1;\nawait providers.privateStateProvider.set(a, b);')).toEqual([]);
    expect(mentions('await p.setSigningKeyOfSomethingElse(a, b);')).toEqual([]);
  });

  it('buildVaultDeployState decides everything before a transaction exists', () => {
    const { prims, seen } = primitives();
    const constructed = constructedForBuild();

    const { state, circuits } = buildVaultDeployState(prims, {
      constructed,
      offer: NO_OFFER,
      accountAddress: ACCOUNT_PIN,
      authority: COMMITTEE
    });

    expect(circuits).toEqual([...VAULT_CIRCUITS]);
    expect(state.data).toBe(constructed.data);
    expect(state.maintenanceAuthority).toHaveProperty('threshold', 2);
    expect(seen.ledgerReads).toBe(1);
    // Nothing was serialized, submitted or addressed: this builds and checks, and the submitter checks nothing.
    expect(seen.serialized).toEqual([]);
    expect(seen.intents).toEqual([]);
  });

  it('buildVaultDeployState refuses a state whose operations map came out wrong, not only one that went in wrong', () => {
    // A vault deployed missing payout can be deposited into and never pay out, and the runtime's setOperation is
    // never read back: RED WHEN the check on the built state is deleted or weakened.
    const { prims } = primitives();
    class DroppingContractState extends FakeContractState {
      override setOperation(name: string, op: unknown): void {
        if (name === 'payout') return; // accepted, and silently not kept
        super.setOperation(name, op);
      }
    }

    const build = () =>
      buildVaultDeployState(
        { ...prims, ContractState: DroppingContractState },
        { constructed: constructedForBuild(), offer: NO_OFFER, accountAddress: ACCOUNT_PIN, authority: COMMITTEE }
      );

    expect(build).toThrow(/^the vault state this deploy would submit does not carry/);
    expect(build).toThrow('payout');
    expect(build).not.toThrow(/^the compiled vault/);
  });

  it("buildVaultDeployState keeps the runtime's own authority for a single key, rather than rebuilding it", () => {
    const { prims, seen } = primitives();
    const constructed = constructedForBuild();
    const runtimeBuilt = new FakeAuthority([{ tag: 'schnorr', value: 'placeholder-runtime-built' }], 1, 0n);
    constructed.maintenanceAuthority = runtimeBuilt;

    const { state } = buildVaultDeployState(prims, {
      constructed,
      offer: NO_OFFER,
      accountAddress: ACCOUNT_PIN,
      authority: CHOSEN
    });

    // The runtime made this from the key we passed; rebuilding it here would be a second implementation of one rule.
    expect(state.maintenanceAuthority).toBe(runtimeBuilt);
    expect(seen.authorities).toEqual([]);
  });

  it("the transaction submitted is the one this path built, not the constructor's", async () => {
    // The constructor's transaction carries the key the runtime sampled, at another address: submitting it deploys
    // a vault nobody can maintain. RED WHEN anything but the transaction built from the checked state is submitted.
    const { providers } = handBuiltWorld();
    const { prims, seen } = primitives();
    const sentinelTx = { theConstructorsOwn: true };
    providers.__harness.unprovenTx = sentinelTx;

    await submitHandBuiltVaultDeployTx(
      providers,
      { compiledContract: {}, accountAddress: ACCOUNT_PIN, maintenanceAuthority: COMMITTEE },
      prims
    );

    const submitted = providers.__harness.submitted[0];
    // It is the object Transaction.fromParts made, and it carries the intent this path assembled.
    expect(submitted).toHaveProperty('parts');
    expect(seen.intents.length).toBe(1);
    expect(partsOf(submitted)).toContain(seen.intents[0]!.returned);
    expect(submitted).not.toBe(sentinelTx);
  });

  it("the transaction carries this path's network id and its one-hour TTL", async () => {
    // A deploy on the wrong network is a vault the product cannot see.
    const { providers } = handBuiltWorld();
    const { prims, seen } = primitives();
    await submitHandBuiltVaultDeployTx(
      providers,
      { compiledContract: {}, accountAddress: ACCOUNT_PIN, maintenanceAuthority: COMMITTEE },
      prims
    );
    expect(seen.intents[0]!.ttl).toBe('ttl-one-hour');
    expect(partsOf(providers.__harness.submitted[0])[0]).toBe('the-network');
  });

  it('a submission that did not succeed entirely throws, and hands back no address', async () => {
    // A fallible-phase failure lands on chain with the fee taken and the contract not functional; returning an
    // address for it is a failure that looks like a success. RED WHEN the status check is deleted or weakened.
    const { providers, provider } = handBuiltWorld();
    providers.__harness.submitStatus = { status: 'FailFallible', txId: 'tx_partial' };

    const failure = await submitHandBuiltVaultDeployTx(
      providers,
      { compiledContract: {}, accountAddress: ACCOUNT_PIN, maintenanceAuthority: COMMITTEE },
      primitives().prims
    ).then(
      () => null,
      (e: Error) => e
    );

    expect(failure).not.toBeNull();
    expect(failure!.message).toMatch(/did not apply this deploy whole \(it answered FailFallible\)/);
    expect(provider.trace.filter((l: string) => l.startsWith('address '))).toEqual([]);
    expect(provider.signingKeys.size).toBe(0);
  });

  it('requireHandBuiltVaultAuthority keeps every refusal it delegates for', () => {
    // One holder of a key signs once for every seat holding it, so [K,K,K] at threshold 3 is one key wearing a
    // committee's paperwork. RED WHEN the delegation is cut, or any refusal below is lost.
    const refusalFor = (choice: Parameters<typeof requireHandBuiltVaultAuthority>[0]): string => {
      try {
        requireHandBuiltVaultAuthority(choice);
        return '(accepted)';
      } catch (e) {
        return e instanceof Error ? e.message : String(e);
      }
    };
    const K = { tag: 'schnorr', value: 'placeholder-verifying-key-one' };

    // One key at three seats is not a 3-of-3.
    expect(refusalFor({ kind: 'committee', committee: [K, K, K], threshold: 3 })).toMatch(
      /lists at least one key more than once/
    );
    // An empty committee is the unmaintainable state said indirectly.
    expect(refusalFor({ kind: 'committee', committee: [], threshold: 1 })).toMatch(/needs at least one verifying key/);
    // A threshold above the committee size is the same state again.
    expect(refusalFor({ kind: 'committee', committee: [K], threshold: 2 })).toMatch(/cannot have threshold 2/);
    // A single key with no recorded replacement is an unrecorded one.
    // @ts-expect-error a single key with no record of what replaces it is the invalid input this refusal is about
    expect(refusalFor({ kind: 'single-key', signingKey: K })).toMatch(/RECORDED temporary state/);
    // An absent choice is not a default.
    expect(refusalFor(undefined)).toMatch(/no maintenance authority was given/);
  });

  it('the report states the authority that was actually installed, for both kinds', async () => {
    // A committee deploy reporting a single key would record an authority the chain does not have.
    const c = handBuiltWorld();
    const outC = await submitHandBuiltVaultDeployTx(
      c.providers,
      { compiledContract: {}, accountAddress: ACCOUNT_PIN, maintenanceAuthority: COMMITTEE },
      primitives().prims
    );
    expect(outC.authority).toEqual({ kind: 'committee', committeeSize: 3, threshold: 2 });

    const k = handBuiltWorld();
    const outK = await submitHandBuiltVaultDeployTx(
      k.providers,
      { compiledContract: {}, accountAddress: ACCOUNT_PIN, maintenanceAuthority: CHOSEN },
      primitives().prims
    );
    expect(outK.authority).toEqual({
      kind: 'single-key',
      committeeSize: 1,
      threshold: 1,
      fixedBy: CHOSEN.temporary.fixedBy
    });
    const printed = JSON.stringify([outC.authority, outK.authority]);
    expect(printed).not.toContain(CHOSEN.signingKey.value);
    for (const key of COMMITTEE.committee) expect(printed).not.toContain(key.value);
  });

  it('the key the runtime sampled reaches nothing this deploy returns, stores or reports', async () => {
    // Under a committee the runtime samples a key and this path discards it; the fake hands one back so any leak of
    // the constructor's private half turns this red.
    const { providers, provider } = handBuiltWorld();
    const sentinel = providers.__harness.sampledSentinel;
    const out = await submitHandBuiltVaultDeployTx(
      providers,
      { compiledContract: {}, accountAddress: ACCOUNT_PIN, maintenanceAuthority: COMMITTEE },
      primitives().prims
    );
    expect(everything(out)).not.toContain(sentinel);
    expect(everything([...provider.store.entries()])).not.toContain(sentinel);
    expect(everything([...provider.signingKeys.entries()])).not.toContain(sentinel);
    expect(provider.trace.join('\n')).not.toContain(sentinel);
    // The sweep finds the sentinel when it is there, so the "not found" checks above can fail.
    expect(everything({ anywhere: sentinel })).toContain(sentinel);
  });

  it("the address returned is the one derived from the state this path built, not the constructor's", async () => {
    // The constructor's address is derived from the interim authority: a vault carrying a sampled key, not the
    // committee.
    const { providers } = handBuiltWorld();
    const out = await submitHandBuiltVaultDeployTx(
      providers,
      { compiledContract: {}, accountAddress: ACCOUNT_PIN, maintenanceAuthority: COMMITTEE },
      primitives().prims
    );
    expect(out.contractAddress).not.toBe(providers.__harness.constructorAddress);
    expect(out.contractAddress).not.toBe(VAULT_A);
  });

  it("the key-on-disk check and the address-shape check guard this path too, not only the SDK's", async () => {
    // Decoding hex truncates silently on anything it does not like, so without the address check the constructor
    // is handed a short or empty argument instead of being refused.
    const noKeys = world({ keys: [] });
    noKeys.providers.__harness.constructedState = () => {
      throw new Error('unreached');
    };
    const keyFailure = await submitHandBuiltVaultDeployTx(
      noKeys.providers,
      { compiledContract: {}, accountAddress: ACCOUNT_PIN, maintenanceAuthority: COMMITTEE },
      primitives().prims
    ).then(
      () => null,
      (e: Error) => e
    );
    expect(keyFailure!.message).toMatch(/verifier keys are not on disk/);
    expect(keyFailure!.message).toContain('compile step');
    expect(noKeys.providers.__harness.unprovenCalls).toEqual([]);

    for (const bad of ['', '   ', 'not-hex', 'ab'.repeat(31), 'ab'.repeat(33)]) {
      const w = handBuiltWorld();
      const failure = await submitHandBuiltVaultDeployTx(
        w.providers,
        { compiledContract: {}, accountAddress: bad, maintenanceAuthority: COMMITTEE },
        primitives().prims
      ).then(
        () => null,
        (e: Error) => e
      );
      expect(failure!.message).toMatch(/not 32 bytes of ` ?hex|not 32 bytes of hex/);
      expect(failure!.message).toContain('can never be redirected');
      expect(w.providers.__harness.unprovenCalls).toEqual([]);
    }
  });

  it('the account pin is compared whole and case-insensitively, not by prefix', async () => {
    // The near misses: one byte different at each end, refused; the same address in the other case, accepted.
    const lastByteDiffers = ACCOUNT_PIN.slice(0, 62) + 'ff';
    const firstByteDiffers = 'ff' + ACCOUNT_PIN.slice(2);
    for (const near of [lastByteDiffers, firstByteDiffers]) {
      const { providers } = handBuiltWorld({ account: near });
      const failure = await submitHandBuiltVaultDeployTx(
        providers,
        { compiledContract: {}, accountAddress: ACCOUNT_PIN, maintenanceAuthority: COMMITTEE },
        primitives().prims
      ).then(
        () => null,
        (e: Error) => e
      );
      expect(failure!.message).toMatch(/married to a DIFFERENT account/);
      expect(providers.__harness.submitted).toEqual([]);
    }

    const upper = handBuiltWorld({ account: ACCOUNT_PIN });
    await expect(
      submitHandBuiltVaultDeployTx(
        upper.providers,
        {
          compiledContract: {},
          accountAddress: ACCOUNT_PIN.toUpperCase(),
          maintenanceAuthority: COMMITTEE
        },
        primitives().prims
      )
    ).resolves.toBeDefined();
  });

  it("an unbuildable committee refuses with a sentence naming the seat and the file, not the runtime's", () => {
    // The runtime refuses a malformed verifying key in words that name neither the seat nor the file; this wraps
    // it, and a well-formed key nobody holds is accepted, which nothing here can tell.
    const { prims } = primitives();
    const exploding: VaultDeployPrimitives = {
      ...prims,
      ContractMaintenanceAuthority: class {
        constructor() {
          throw new Error('failed to fill whole buffer');
        }
      }
    };
    const build = () =>
      buildVaultDeployState(exploding, {
        constructed: constructedForBuild(),
        offer: NO_OFFER,
        accountAddress: ACCOUNT_PIN,
        authority: COMMITTEE
      });

    expect(build).toThrow(/committee of 3 could not be built/);
    expect(build).toThrow('failed to fill whole buffer');
    expect(build).toThrow('.midnight/');
    expect(build).toThrow('Nothing has been spent');
    expect(build).toThrow(
      /well formed but whose signing half\s+nobody holds|well formed but whose signing half nobody holds/
    );
  });

  it('the deploy refuses an empty address rather than filing under a shared prefix, through the path', async () => {
    // Driven through the deploy, because addressing the store raw leaves the same trace as the rule and lacks only
    // its refusal.
    const { providers, provider } = handBuiltWorld();
    const { prims } = primitives();
    const emptyAddress: VaultDeployPrimitives = {
      ...prims,
      ContractDeploy: class {
        address = '';
        constructor(public state: unknown) {}
      }
    };
    const failure = await submitHandBuiltVaultDeployTx(
      providers,
      { compiledContract: {}, accountAddress: ACCOUNT_PIN, maintenanceAuthority: COMMITTEE },
      emptyAddress
    ).then(
      () => null,
      (e: Error) => e
    );

    expect(failure!.message).toMatch(/refusing to address a vault's private state by an empty address/);
    expect(failure!.message).toContain('shared one');
    expect(provider.signingKeys.size).toBe(0);
  });

  it('the finalized transaction data reaches the caller, so a fee and a txId are not lost', async () => {
    // The txId and status are what a deploy report reads.
    const { providers } = handBuiltWorld();
    const out = await submitHandBuiltVaultDeployTx(
      providers,
      { compiledContract: {}, accountAddress: ACCOUNT_PIN, maintenanceAuthority: COMMITTEE },
      primitives().prims
    );
    expect(out.deployTxData.public.txId).toBe('tx_vault_handbuilt');
    expect(out.deployTxData.public.status).toBe('SucceedEntirely');
    expect(out.deployTxData.public.contractAddress).toBe(out.contractAddress);
  });
});
