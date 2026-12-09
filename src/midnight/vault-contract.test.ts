/** The vault's deploy, its find and its circuit list, and which private state each touches. */
import { describe, expect, it } from 'vitest';

import vaultInfo from '../../contracts/managed-vault/compiler/contract-info.json';
import { ACCOUNT, CHOSEN, SAMPLED, VAULT_A, VAULT_B, world } from './a-vault-world-on-a-fake-sdk.test-support.js';

const {
  VAULT_CIRCUITS,
  assertVaultCircuitSet,
  addressVaultPrivateState,
  ACCOUNT_CIRCUITS_A_VAULT_CALLS,
  ACCOUNT_CIRCUITS_EVERY_VAULT_CIRCUIT_CALLS,
  requireVaultMaintenanceAuthority,
  deployVaultContract,
  findDeployedVaultContract
} = await import('./vault-contract.js');
const { DEPLOYED_CIRCUITS } = await import('./deferral.js');

/** The account's private-state id, exactly as `ledger.ts` composes it. */
const ACCOUNT_STATE_ID = 'confidential-accounts-stagenet:default';

/** The account's deployed operations, from the account's own list so this fixture cannot describe an old account. */
const ACCOUNT_OPS: string[] = [...DEPLOYED_CIRCUITS];

/** The physical key the level store would use for one contract's state. */
const physical = (address: string, id: string) => `${address}:${id}`;

describe('the vault chooses its maintenance authority, deliberately, or not at all', () => {
  it('refuses an absent choice before anything is deployed', async () => {
    const { providers } = world();
    await expect(
      deployVaultContract(providers, {
        compiledContract: {},
        accountAddress: ACCOUNT,
        maintenanceAuthority: undefined
      })
    ).rejects.toThrow(/no maintenance authority was given/);
    // Nothing reached the SDK, so nothing could have been sampled.
    expect(providers.__harness.deployCalls).toEqual([]);
    expect(SAMPLED).toEqual([]);
  });

  it('passes the chosen key, so the SDK never reaches its sampling default', async () => {
    const { providers } = world();
    await deployVaultContract(providers, {
      compiledContract: {},
      accountAddress: ACCOUNT,
      maintenanceAuthority: CHOSEN
    });
    const [call] = providers.__harness.deployCalls;
    expect(call?.signingKey).toEqual(CHOSEN.signingKey);
    // The fake samples a key when none is passed, as the SDK does, so an empty SAMPLED means the chosen key was used.
    expect(SAMPLED).toEqual([]);
  });

  it('refuses a committee and an empty committee by name rather than recording one the chain would not have', () => {
    for (const choice of [
      { kind: 'committee' as const, committee: [{ tag: 'schnorr', value: 'k' }], threshold: 1 },
      { kind: 'unmaintainable' as const }
    ]) {
      const refusal = () => requireVaultMaintenanceAuthority(choice);
      expect(refusal).toThrow(/cannot be deployed with a "/);
      // It names the source of the limit rather than asserting one.
      expect(refusal).toThrow(/ContractExecutable\.js:276-290/);
      expect(refusal).toThrow(/replaceAuthority/);
      expect(refusal).toThrow(/submitHandBuiltVaultDeployTx/);
    }
  });

  it('still requires a single key to be recorded as temporary', () => {
    expect(() =>
      // @ts-expect-error a single key with no record of what replaces it is the invalid input this refusal is about
      requireVaultMaintenanceAuthority({ kind: 'single-key', signingKey: { tag: 'schnorr', value: 'k' } })
    ).toThrow(/temporary\.fixedBy must name/);
  });

  it('reports the authority as a shape and never as key material', async () => {
    const { providers } = world();
    const out = await deployVaultContract(providers, {
      compiledContract: {},
      accountAddress: ACCOUNT,
      maintenanceAuthority: CHOSEN
    });
    expect(out.authority).toEqual({
      kind: 'single-key',
      committeeSize: 1,
      threshold: 1,
      fixedBy: CHOSEN.temporary.fixedBy
    });
    expect(JSON.stringify(out.authority)).not.toContain(CHOSEN.signingKey.value);
  });
});

describe('the vault deploy refuses what it can refuse before anything is spent', () => {
  it('refuses an account address that is not 32 bytes of hex, and says the pin is permanent', async () => {
    const { providers } = world();
    for (const bad of ['', 'not-hex', 'ab'.repeat(31), `0x${'ac'.repeat(32)}`]) {
      await expect(
        deployVaultContract(providers, {
          compiledContract: {},
          accountAddress: bad,
          maintenanceAuthority: CHOSEN
        })
      ).rejects.toThrow(/married to ONE account/);
    }
    expect(providers.__harness.deployCalls).toEqual([]);
  });

  it('refuses when the vault has no verifier keys on disk, and names the step that builds them', async () => {
    const { providers } = world({ keys: ['deposit', 'payout'] });
    await expect(
      deployVaultContract(providers, {
        compiledContract: {},
        accountAddress: ACCOUNT,
        maintenanceAuthority: CHOSEN
      })
    ).rejects.toThrow(/vault's own compile step/);
    expect(providers.__harness.deployCalls).toEqual([]);
  });

  it('hands the constructor the account as a contract reference, and nothing else', async () => {
    const { providers } = world();
    await deployVaultContract(providers, {
      compiledContract: {},
      accountAddress: ACCOUNT,
      maintenanceAuthority: CHOSEN
    });
    const [call] = providers.__harness.deployCalls;
    expect(call?.args.map((arg) => Buffer.from(arg.bytes).toString('hex'))).toEqual([ACCOUNT]);
  });

  it('reports the operations map it actually deployed rather than asserting it', async () => {
    // A wrong shape after the submission is reported, never thrown: the address exists, and losing it is worse.
    const { providers } = world({ deployedOps: ['deposit', 'payout'] });
    const out = await deployVaultContract(providers, {
      compiledContract: {},
      accountAddress: ACCOUNT,
      maintenanceAuthority: CHOSEN
    });
    expect(out.contractAddress).toBe(VAULT_B);
    expect(out.circuits).toEqual(['deposit', 'payout']);
  });
});

describe('vault private state is addressed per vault, before every access', () => {
  it('the deploy writes no private state at all, so there is none to read wrongly', async () => {
    const { providers, provider } = world();
    // An SDK entry point for the account ran last and left the store pointing there, with the account's view in it.
    provider.setContractAddress(ACCOUNT);
    await provider.set(ACCOUNT_STATE_ID, { marker: 'the account' });

    await deployVaultContract(providers, {
      compiledContract: {},
      accountAddress: ACCOUNT,
      maintenanceAuthority: CHOSEN
    });

    // No `privateStateId` was passed, so nothing was written under any prefix.
    expect(providers.__harness.deployCalls[0]).not.toHaveProperty('privateStateId');
    expect([...provider.store.keys()]).toEqual([physical(ACCOUNT, ACCOUNT_STATE_ID)]);
    // The account's own record is exactly as it was.
    expect(provider.store.get(physical(ACCOUNT, ACCOUNT_STATE_ID))).toEqual({ marker: 'the account' });
  });

  it("the signing key is filed under the vault's address, never the account's", async () => {
    const { providers, provider } = world();
    provider.setContractAddress(ACCOUNT);
    await deployVaultContract(providers, {
      compiledContract: {},
      accountAddress: ACCOUNT,
      maintenanceAuthority: CHOSEN
    });
    expect(provider.signingKeys.get(VAULT_B)).toEqual(CHOSEN.signingKey);
    expect(provider.signingKeys.get(ACCOUNT)).toBeUndefined();
  });

  it('the find reads only the vault it was asked for, and opens no private state', async () => {
    const { providers, provider } = world();
    await findDeployedVaultContract(providers, { compiledContract: {}, contractAddress: VAULT_B });
    // RED WHEN the find reads another contract, or touches the private state store at all.
    expect(provider.trace).toEqual([`query ${VAULT_B}`]);
  });

  it('a vault find reads and writes nothing in the private state store', async () => {
    const { providers, provider } = world();
    provider.setContractAddress(ACCOUNT);
    await provider.set(ACCOUNT_STATE_ID, { marker: 'the account' });
    provider.trace.length = 0;

    await findDeployedVaultContract(providers, { compiledContract: {}, contractAddress: VAULT_B });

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
    await findDeployedVaultContract(providers, { compiledContract: {}, contractAddress: VAULT_A });
    expect(providers.__harness.interfaces).toEqual([{ contractAddress: VAULT_A, privateStateId: undefined }]);
  });

  it('two vaults in one process keep their own addressing, in either order', async () => {
    const { providers, provider } = world();
    await findDeployedVaultContract(providers, { compiledContract: {}, contractAddress: VAULT_A });
    await findDeployedVaultContract(providers, { compiledContract: {}, contractAddress: VAULT_B });
    await findDeployedVaultContract(providers, { compiledContract: {}, contractAddress: VAULT_A });

    // Every find read its own vault; none inherited the previous one.
    expect(provider.trace).toEqual([`query ${VAULT_A}`, `query ${VAULT_B}`, `query ${VAULT_A}`]);
    expect(providers.__harness.interfaces.map((i) => i.contractAddress)).toEqual([VAULT_A, VAULT_B, VAULT_A]);
  });

  it('refuses an empty address rather than filing under a shared prefix', () => {
    const { providers, provider } = world();
    const absent: unknown[] = ['', '   ', undefined, null];
    for (const bad of absent) {
      // @ts-expect-error an absent address is the invalid input this refusal is about
      expect(() => addressVaultPrivateState(providers, bad)).toThrow(/empty address/);
    }
    expect(provider.trace).toEqual([]);
  });
});

describe("the vault's find", () => {
  it('accepts a whole vault and reports the four circuits from the chain', async () => {
    const { providers } = world();
    const found = await findDeployedVaultContract(providers, { compiledContract: {}, contractAddress: VAULT_A });
    expect(found.circuits).toEqual([...VAULT_CIRCUITS].sort());
    expect(typeof found.callTx.payout).toBe('function');
  });

  it('says so when the address is an account rather than failing on verifier keys', async () => {
    const { providers } = world({ chain: { [ACCOUNT]: ACCOUNT_OPS } });
    const failure = await findDeployedVaultContract(providers, { compiledContract: {}, contractAddress: ACCOUNT }).then(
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
        { compiledContract: {}, contractAddress: VAULT_A }
        // The count is read off the vault's list, not typed: a literal is a second copy of the number.
      )
    ).rejects.toThrow(new RegExp(`does not carry the ${VAULT_CIRCUITS.length} circuits a vault has`));

    const long = world({ chain: { [VAULT_A]: [...VAULT_CIRCUITS, 'somethingElse'] } });
    await expect(
      findDeployedVaultContract(long.providers, { compiledContract: {}, contractAddress: VAULT_A })
    ).rejects.toThrow(/has been maintained since/);
  });

  it('refuses a deployed verifier key that differs, by name', async () => {
    const { providers } = world({ corrupt: 'payout' });
    await expect(
      findDeployedVaultContract(providers, { compiledContract: {}, contractAddress: VAULT_A })
    ).rejects.toThrow(/Following operations: payout/);
  });

  // A vault from an older build passes the circuit and key checks above, and a client reading its fifth field
  // reads past the end of its ledger: refused on the one thing that differs.
  it('refuses a vault whose ledger is a field short, with the same circuits and the same keys', async () => {
    const { providers } = world({ ledgerSlots: [0, 1, 2, 3] });
    const failure = await findDeployedVaultContract(providers, { compiledContract: {}, contractAddress: VAULT_A }).then(
      () => null,
      (e: Error) => e
    );
    /* RED WHEN the find resolves a vault this build cannot read, which is the defect this file is about. */
    expect(failure).not.toBeNull();
    expect(failure!.message).toMatch(/holds 4 ledger fields/);
    expect(failure!.message).toMatch(/compiled has 15/);
    /* RED WHEN a refusal on the money path does not say whether money moved. */
    expect(failure!.message).toMatch(/Nothing was proved, submitted or spent\./);
    /* RED WHEN the address is printed. */
    expect(failure!.message).not.toContain(VAULT_A);
  });

  it('refuses before it hands back a call interface, so no circuit can be built on it', async () => {
    const { providers } = world({ ledgerSlots: [0, 1, 3] });
    await expect(
      findDeployedVaultContract(providers, { compiledContract: {}, contractAddress: VAULT_A })
    ).rejects.toThrow();
    /* RED WHEN the refusal happens after the interface is made, which is a call away from a fee. */
    expect(providers.__harness.interfaces).toEqual([]);
  });

  it('lets a vault of this build\x27s own ledger through, which every payment needs', async () => {
    const { providers } = world();
    /* RED WHEN the gate refuses the vault this build deploys. */
    const found = await findDeployedVaultContract(providers, { compiledContract: {}, contractAddress: VAULT_A });
    expect(found.circuits).toEqual([...VAULT_CIRCUITS].sort());
  });

  it('a bare address with no contract is our ignorance, not an empty vault', async () => {
    const { providers } = world({ chain: { [VAULT_A]: null } });
    const failure = await findDeployedVaultContract(providers, { compiledContract: {}, contractAddress: VAULT_A }).then(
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
    expect(ACCOUNT_CIRCUITS_EVERY_VAULT_CIRCUIT_CALLS.retire).toEqual(['retireVault']);
  });

  it("each vault circuit's calls into the account are the ones its source makes, one by one", () => {
    /* RED WHEN: two circuits' entries are swapped, or a call is added to a circuit that makes none, which the union above cannot see: a device proving that circuit would fetch the wrong account key. */
    /* Read off contracts/src/Vault.compact: payout :591, payoutUnshielded :729, batchPayout :667, splitNote :771 and setNonceSecret :820 (both through askForChange), retire :893. */
    expect(ACCOUNT_CIRCUITS_EVERY_VAULT_CIRCUIT_CALLS).toEqual({
      batchPayout: ['recordBatchFromVault'],
      deposit: [],
      depositUnshielded: [],
      forgetUnshielded: [],
      mergeNotes: [],
      payout: ['recordPaymentFromVault'],
      payoutUnshielded: ['recordPaymentFromVault'],
      retire: ['retireVault'],
      setNonceSecret: ['approveVaultChange'],
      splitNote: ['approveVaultChange'],
      writeSecretCopy: []
    });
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
