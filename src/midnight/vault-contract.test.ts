/** The vault's find and its circuit list, and that the find touches no private state. */
import { readFileSync } from 'node:fs';

import vaultInfo from 'vaults-contracts/vault/contract-info.json';
import { describe, expect, it } from 'vitest';

import { ACCOUNT, VAULT_A, VAULT_B, VAULT_COMPILED, world } from './a-vault-world-on-a-fake-sdk.test-support.js';

const {
  VAULT_CIRCUITS,
  assertVaultCircuitSet,
  addressVaultPrivateState,
  ACCOUNT_CIRCUITS_A_VAULT_CALLS,
  ACCOUNT_CIRCUITS_EVERY_VAULT_CIRCUIT_CALLS,
  findDeployedVaultContract
} = await import('vaults-core/midnight/vault-contract.js');
const { DEPLOYED_CIRCUITS } = await import('vaults-core/midnight/deferral.js');

/** Each circuit the compiled vault exports, with the account circuits it calls through every helper it reaches, sorted. */
const callsIntoTheAccount = (compiled: string): Map<string, string[]> => {
  const starts = [...compiled.matchAll(/^ {2}(?:async )?(_[A-Za-z0-9]+_\d+)\(/gmu)].map(
    (m) => [m[1] ?? '', m.index] as const
  );
  const bodies = new Map(
    starts.map(([name, at], i) => [name, compiled.slice(at, starts[i + 1]?.[1] ?? compiled.length)])
  );
  const helpersIn = (body: string): string[] =>
    [...body.matchAll(/this\.(_[A-Za-z0-9]+_\d+)\(/gu)].map((m) => m[1] ?? '');
  const reached = (from: readonly string[]): string[] => {
    const seen = new Set<string>();
    const calls = new Set<string>();
    const queue = [...from];
    for (let name = queue.pop(); name !== undefined; name = queue.pop()) {
      if (seen.has(name)) continue;
      seen.add(name);
      const body = bodies.get(name) ?? '';
      for (const m of body.matchAll(/calleeCircuitId: '([A-Za-z0-9]+)'/gu)) calls.add(m[1] ?? '');
      queue.push(...helpersIn(body));
    }
    return [...calls].sort();
  };
  const exported = compiled.slice(
    compiled.indexOf('    this.circuits = {'),
    compiled.indexOf('    this.impureCircuits = {')
  );
  const parts = exported.split(/^ {6}(?:async )?([A-Za-z0-9]+)(?:\(|: async \()/mu);
  const proved = new Set<string>(VAULT_CIRCUITS);
  const out = new Map<string, string[]>();
  for (let i = 1; i < parts.length; i += 2) {
    const circuit = parts[i] ?? '';
    if (proved.has(circuit)) out.set(circuit, reached(helpersIn(parts[i + 1] ?? '')));
  }
  return out;
};

/** The account's private-state id, exactly as `ledger.ts` composes it. */
const ACCOUNT_STATE_ID = 'confidential-accounts-stagenet:default';

/** The account's deployed operations, from the account's own list so this fixture cannot describe an old account. */
const ACCOUNT_OPS: string[] = [...DEPLOYED_CIRCUITS];

/** The physical key the level store would use for one contract's state. */
const physical = (address: string, id: string) => `${address}:${id}`;

describe('vault private state is addressed per vault, before every access', () => {
  it('the find reads only the vault it was asked for, and opens no private state', async () => {
    const { providers, provider } = world();
    await findDeployedVaultContract(providers, { compiledContract: VAULT_COMPILED, contractAddress: VAULT_B });
    // RED WHEN the find reads another contract, or touches the private state store at all.
    expect(provider.trace).toEqual([`query ${VAULT_B}`]);
  });

  it('a vault find reads and writes nothing in the private state store', async () => {
    const { providers, provider } = world();
    await provider.forContract(ACCOUNT).set?.(ACCOUNT_STATE_ID, { marker: 'the account' });
    provider.trace.length = 0;

    await findDeployedVaultContract(providers, { compiledContract: VAULT_COMPILED, contractAddress: VAULT_B });

    expect(provider.trace.filter((l) => l.startsWith('get '))).toEqual([]);
    expect(provider.trace.filter((l) => l.startsWith('set '))).toEqual([]);
    // It samples no signing key, as the SDK's own find would when the store holds none: a key that maintains
    // nothing, stored where a later replaceAuthority reads the real one.
    expect(provider.trace.filter((l) => l.startsWith('setSigningKey'))).toEqual([]);
    expect(provider.signingKeys.size).toBe(0);
    // The account's record is untouched.
    expect(provider.store.get(physical(ACCOUNT, ACCOUNT_STATE_ID))).toEqual({ marker: 'the account' });
  });

  it('the call interface it hands back carries no privateStateId, so no call reads private state', async () => {
    const { providers } = world();
    await findDeployedVaultContract(providers, { compiledContract: VAULT_COMPILED, contractAddress: VAULT_A });
    expect(providers.__harness.interfaces).toEqual([{ contractAddress: VAULT_A, privateStateId: undefined }]);
  });

  it('two vaults in one process keep their own addressing, in either order', async () => {
    const { providers, provider } = world();
    await findDeployedVaultContract(providers, { compiledContract: VAULT_COMPILED, contractAddress: VAULT_A });
    await findDeployedVaultContract(providers, { compiledContract: VAULT_COMPILED, contractAddress: VAULT_B });
    await findDeployedVaultContract(providers, { compiledContract: VAULT_COMPILED, contractAddress: VAULT_A });

    // Every find read its own vault; none inherited the previous one.
    expect(provider.trace).toEqual([`query ${VAULT_A}`, `query ${VAULT_B}`, `query ${VAULT_A}`]);
    expect(providers.__harness.interfaces.map((i) => i.contractAddress)).toEqual([VAULT_A, VAULT_B, VAULT_A]);
  });

  it('refuses an empty address rather than filing under a shared prefix', () => {
    const { provider } = world();
    const absent: unknown[] = ['', '   ', undefined, null];
    for (const bad of absent) {
      // @ts-expect-error an absent address is the invalid input this refusal is about
      expect(() => addressVaultPrivateState(bad)).toThrow(/empty address/);
    }
    expect(provider.trace).toEqual([]);
  });
});

describe("the vault's find", () => {
  it('accepts a whole vault and reports the four circuits from the chain', async () => {
    const { providers } = world();
    const found = await findDeployedVaultContract(providers, {
      compiledContract: VAULT_COMPILED,
      contractAddress: VAULT_A
    });
    expect(found.circuits).toEqual([...VAULT_CIRCUITS].sort());
    expect(typeof found.callTx.payout).toBe('function');
  });

  it('says so when the address is an account rather than failing on verifier keys', async () => {
    const { providers } = world({ chain: { [ACCOUNT]: ACCOUNT_OPS } });
    const failure = await findDeployedVaultContract(providers, {
      compiledContract: VAULT_COMPILED,
      contractAddress: ACCOUNT
    }).then(
      () => null,
      (e: Error) => e
    );
    expect(failure).not.toBeNull();
    expect(failure!.message).toMatch(/THIS IS AN ACCOUNT, NOT A VAULT/);
    // It points at the account's own find rather than leaving a reader to guess.
    expect(failure!.message).toMatch(/findDeployedPartialContract/);
    // And it does not print the address.
    expect(failure!.message).not.toContain(ACCOUNT);
  });

  it('refuses a vault missing a circuit, and one carrying an extra', async () => {
    const short = world({ chain: { [VAULT_A]: ['deposit', 'payout', 'retire'] } });
    await expect(
      findDeployedVaultContract(
        short.providers,
        { compiledContract: VAULT_COMPILED, contractAddress: VAULT_A }
        // The count is read off the vault's list, not typed: a literal is a second copy of the number.
      )
    ).rejects.toThrow(new RegExp(`does not carry the ${VAULT_CIRCUITS.length} circuits a vault has`));

    const long = world({ chain: { [VAULT_A]: [...VAULT_CIRCUITS, 'somethingElse'] } });
    await expect(
      findDeployedVaultContract(long.providers, { compiledContract: VAULT_COMPILED, contractAddress: VAULT_A })
    ).rejects.toThrow(/has been maintained since/);
  });

  it('refuses a deployed verifier key that differs, by name', async () => {
    const { providers } = world({ corrupt: 'payout' });
    await expect(
      findDeployedVaultContract(providers, { compiledContract: VAULT_COMPILED, contractAddress: VAULT_A })
    ).rejects.toThrow(/Following operations: payout/);
  });

  // A vault from an older build passes the circuit and key checks above, and a client reading its fifth field
  // reads past the end of its ledger: refused on the one thing that differs.
  it('refuses a vault whose ledger is a field short, with the same circuits and the same keys', async () => {
    const { providers } = world({ ledgerSlots: [0, 1, 2, 3] });
    const failure = await findDeployedVaultContract(providers, {
      compiledContract: VAULT_COMPILED,
      contractAddress: VAULT_A
    }).then(
      () => null,
      (e: Error) => e
    );
    /* RED WHEN the find resolves a vault this build cannot read, which is the defect this file is about. */
    expect(failure).not.toBeNull();
    expect(failure!.message).toMatch(/holds 4 ledger fields/);
    expect(failure!.message).toMatch(/compiled has 23/);
    /* RED WHEN a refusal on the money path does not say whether money moved. */
    expect(failure!.message).toMatch(/Nothing was proved, submitted or spent\./);
    /* RED WHEN the address is printed. */
    expect(failure!.message).not.toContain(VAULT_A);
  });

  it('refuses before it hands back a call interface, so no circuit can be built on it', async () => {
    const { providers } = world({ ledgerSlots: [0, 1, 3] });
    await expect(
      findDeployedVaultContract(providers, { compiledContract: VAULT_COMPILED, contractAddress: VAULT_A })
    ).rejects.toThrow();
    /* RED WHEN the refusal happens after the interface is made, which is a call away from a fee. */
    expect(providers.__harness.interfaces).toEqual([]);
  });

  it('lets a vault of this build\x27s own ledger through, which every payment needs', async () => {
    const { providers } = world();
    /* RED WHEN the gate refuses the vault this build deploys. */
    const found = await findDeployedVaultContract(providers, {
      compiledContract: VAULT_COMPILED,
      contractAddress: VAULT_A
    });
    expect(found.circuits).toEqual([...VAULT_CIRCUITS].sort());
  });

  it('a bare address with no contract is our ignorance, not an empty vault', async () => {
    const { providers } = world({ chain: { [VAULT_A]: null } });
    const failure = await findDeployedVaultContract(providers, {
      compiledContract: VAULT_COMPILED,
      contractAddress: VAULT_A
    }).then(
      () => null,
      (e: Error) => e
    );
    expect(failure!.message).toMatch(/not an empty vault/);
    expect(failure!.message).toMatch(/indexer has not caught up/);
    expect(failure!.message).not.toContain(VAULT_A);
  });
});

describe("the vault's circuit list is the vault's", () => {
  it('is exactly what the compiler declares, sorted, read off the artefact, not typed in', () => {
    // The compiler's own answer: a vault that gains or loses a circuit fails here when it is recompiled.
    const provable = vaultInfo.circuits
      .filter((c) => c.proof === true)
      .map((c) => String(c.name))
      .sort();
    expect([...VAULT_CIRCUITS]).toEqual(provable);
    expect([...VAULT_CIRCUITS]).toEqual([...VAULT_CIRCUITS].sort());
  });

  it('the account circuits a vault calls are one list, and exactly the ones the compiler says the vault may call', () => {
    const callable = (vaultInfo.contracts.find((c) => c.name === 'Acct')?.circuits ?? [])
      .map((c) => String(c.name))
      .sort();
    /* RED WHEN: a vault circuit's call into the account is left out (a retire proved on a device would look its key up in the vault's set), or one is listed that no vault circuit can make. */
    expect([...ACCOUNT_CIRCUITS_A_VAULT_CALLS]).toEqual(callable);
    /* RED WHEN: a vault circuit has no entry, so which account circuits it calls is nobody's answer. */
    expect(Object.keys(ACCOUNT_CIRCUITS_EVERY_VAULT_CIRCUIT_CALLS).sort()).toEqual([...VAULT_CIRCUITS]);
    expect(ACCOUNT_CIRCUITS_EVERY_VAULT_CIRCUIT_CALLS.retire).toEqual(['vaultGovernance']);
  });

  it("each vault circuit's calls into the account are the ones its compiled code makes, through every helper", () => {
    const made = callsIntoTheAccount(
      readFileSync(new URL('../../contracts/managed-vault/contract/index.js', import.meta.url), 'utf8')
    );
    /* RED WHEN: the compiled vault is read as calling nothing, and the comparison below proves nothing. */
    expect(made.get('retire')).toEqual(['vaultGovernance']);
    /* RED WHEN: a vault circuit's call into the account is added, dropped or swapped in the vault and its row is not: a device proving it would fetch the wrong account key. */
    expect(new Map(Object.entries(ACCOUNT_CIRCUITS_EVERY_VAULT_CIRCUIT_CALLS))).toEqual(made);
  });

  it('the account tells it refuses on are circuits the account actually deploys', () => {
    // RED WHEN: the account stops deploying all three names the refusal uses by hand, so "this is an account" never fires.
    const tells = ['adopt', 'recordPaymentFromVault', 'setVaultThreshold'];
    expect(tells.some((t) => ACCOUNT_OPS.includes(t))).toBe(true);
  });

  it('names the thing being described, because the same refusal fires twice', () => {
    expect(() => assertVaultCircuitSet(['deposit'], 'the compiled vault')).toThrow(
      /^the compiled vault does not carry/
    );
    expect(() => assertVaultCircuitSet(['deposit'], 'the contract at the address given')).toThrow(
      /^the contract at the address given does not carry/
    );
  });

  it('accepts the whole set in any order', () => {
    // Reversed rather than re-typed: a hand-written list here is a third copy of the vault's circuits.
    expect(() => assertVaultCircuitSet([...VAULT_CIRCUITS].reverse(), 'the compiled vault')).not.toThrow();
  });
});
