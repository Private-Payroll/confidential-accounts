/** The vault's circuit list, and the account circuits each of its circuits calls. */
import { readFileSync } from 'node:fs';

import vaultInfo from 'vaults-contracts/vault/contract-info.json';
import { describe, expect, it } from 'vitest';

const { VAULT_CIRCUITS, ACCOUNT_CIRCUITS_A_VAULT_CALLS, ACCOUNT_CIRCUITS_EVERY_VAULT_CIRCUIT_CALLS } =
  await import('vaults-core/midnight/vault-contract.js');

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
});
