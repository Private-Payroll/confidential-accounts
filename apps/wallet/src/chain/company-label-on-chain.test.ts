import { createConstructorContext } from '@midnight-ntwrk/compact-runtime';
import { ChargedState, ContractMaintenanceAuthority, ContractState, StateValue } from '@midnightntwrk/ledger-v9';
import { schnorr } from '@noble/curves/secp256k1.js';
import { governanceInAccountState } from 'midnight-identity/profile/account-state';
import type { AccountAddress, VaultAddress } from 'midnight-identity/profile/company-label';
import { COMPANY_LABEL_ENTRY, companyLabelOf } from 'midnight-identity/profile/company-label';
import type * as ContractAuthority from 'midnight-identity/profile/contract-authority';
import { Contract, ledger, pureCircuits } from 'vaults-contracts/account';
import { foundedAndSealed, seatLeaves } from 'vaults-contracts/test/a-founding-seat-that-sealed';
import {
  AccountSimulator,
  change,
  COMPANY_LABEL,
  FIRST_PAY_KEY_COMMITMENT,
  leafOfDevice,
  PAY_RECORD_KEY,
  privateStateFor,
  removalPayloadFor
} from 'vaults-contracts/test/simulator';
import { Contract as VaultContract, ledger as vaultLedger } from 'vaults-contracts/vault';
import { type AccountPrivateState, witnesses } from 'vaults-contracts/witnesses';
import { toHex } from 'vaults-core/core/crypto.js';
import { sealingKeyPairOf, sealPayKeyTo } from 'vaults-core/midnight/on-chain-seal.js';
import { accountAddressFrom, vaultAddressFrom } from 'vaults-core/testing/branded-ids.js';
import { anAccountLedger } from 'vaults-web-shared/testing/an-account-ledger-answering-only-what-a-test-hands-it.js';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('midnight-identity/profile/contract-authority', async (original) => {
  const real = await original<typeof ContractAuthority>();
  return { ...real, authorityIn: vi.fn(real.authorityIn) };
});
const { authorityIn } = await import('midnight-identity/profile/contract-authority');
const { authorityIn: realAuthorityIn } = await vi.importActual<typeof ContractAuthority>(
  'midnight-identity/profile/contract-authority'
);
/* A value queued for one test never reaches the next: the reader goes back to the real one. */
afterEach(() => {
  vi.mocked(authorityIn).mockReset();
  vi.mocked(authorityIn).mockImplementation(realAuthorityIn);
});
const {
  accountFieldsIn,
  accountCarries,
  deployFromIndexerAt,
  foundingInDeployState,
  fromIndexerAt,
  holdersInAccountState,
  holdersOnChain,
  labelInAccountState,
  labelOnAccount,
  paymentsInAccountState,
  predecessorFieldsOf,
  rolesInAccountState,
  seatsInAccountState,
  vaultFieldsIn,
  vaultInState,
  vaultOnChain,
  contractsOnChain
} = await import('./company-label-on-chain.js');

/* The label, holders and seats of an account, read from its serialised state with the wallet's own ledger package. */
const ACCOUNT = accountAddressFrom('dbe119a304f8e7ea882353435c1d536cf2faf4298236a9aae77670e750af65c8');

/** A value that is no address, handed to a reader that must refuse it: the refusal is what the case tests. */
// eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- the brand cannot be made from text that is no address.
const notAnAccount = (text: string): AccountAddress => text as AccountAddress;
const LABEL_BYTES = Uint8Array.from({ length: 32 }, (_, i) => (i * 11 + 5) & 0xff);
/* A label whose last bytes are zero, which is where a trimmed encoding would bite. */
const TRAILING_ZEROS = Uint8Array.from({ length: 32 }, (_, i) => (i < 20 ? i + 1 : 0));

const deployedState = async (label: Uint8Array): Promise<Uint8Array> => {
  const founder = privateStateFor(1);
  const contract = new Contract<AccountPrivateState>(witnesses);
  const { currentContractState } = await contract.initialState(
    createConstructorContext(founder, '0'.repeat(64)),
    leafOfDevice(founder),
    label,
    FIRST_PAY_KEY_COMMITMENT
  );
  return currentContractState.serialize();
};
const hexOf = (b: Uint8Array): string => Buffer.from(b).toString('hex');
/** A state's bytes beside the fields the compiled contract decodes from them, as the wallet's readers take both. */
const bytesAndFields = async (state: Promise<Uint8Array>) => {
  const bytes = await state;
  return [bytes, await accountFieldsIn(bytes)] as const;
};
/* The founding signer's committee key: the one key a company's account is deployed held by. */
const FOUNDING_KEY = Buffer.from(schnorr.getPublicKey(new Uint8Array(32).fill(41))).toString('hex');
/** The state a company's deploy leaves: the constructor's, held by the founding signer's committee key alone. */
const deployHeld = async (label: Uint8Array, keys: string[] = [FOUNDING_KEY]): Promise<Uint8Array> => {
  const state = ContractState.deserialize(await deployedState(label));
  state.maintenanceAuthority = new ContractMaintenanceAuthority(
    keys.map((value) => ({ tag: 'schnorr' as const, value })),
    keys.length,
    0n
  );
  return state.serialize();
};

/** The account's own map of retired vaults, each with the count of removals when it was retired. */
const retiredIn = (vaults: readonly Uint8Array[]): Map<Uint8Array, bigint> => new Map(vaults.map((v) => [v, 0n]));

describe('THE LABEL, READ OFF THE ACCOUNT', () => {
  it('the key it looks under is the key the contract writes the label under', () => {
    /* RED WHEN: the wallet's copy of the entry drifts from the contract's own derivation. */
    expect(COMPANY_LABEL_ENTRY).toBe(hexOf(pureCircuits.companyLabelKey()));
  });

  it('reads exactly the label the constructor was given, from the state the constructor produced', async () => {
    /* RED WHEN: the field index, the map, the key or the value's width is read wrong. */
    for (const bytes of [LABEL_BYTES, TRAILING_ZEROS]) {
      const state = await deployedState(bytes);
      expect(labelInAccountState(await accountFieldsIn(state))).toBe(companyLabelOf(bytes));
    }
  });

  it("agrees with the contract's own decoder about what the account holds", async () => {
    const founder = privateStateFor(1);
    const contract = new Contract<AccountPrivateState>(witnesses);
    const { currentContractState } = await contract.initialState(
      createConstructorContext(founder, '0'.repeat(64)),
      leafOfDevice(founder),
      LABEL_BYTES,
      FIRST_PAY_KEY_COMMITMENT
    );
    const roles = ledger(currentContractState.data).signerRoles;
    expect(hexOf(roles.lookup(pureCircuits.companyLabelKey()))).toBe(hexOf(LABEL_BYTES));
  });

  it('A READ THAT FAILS IS NEVER AN ANSWER, AND NO ACCOUNT IS NOT A LABEL', async () => {
    const label = companyLabelOf(LABEL_BYTES);
    const state = hexOf(await deployedState(LABEL_BYTES));
    expect(await labelOnAccount(ACCOUNT, async () => state)).toEqual({
      of: 'carries',
      label,
      seats: seatsInAccountState(Buffer.from(state, 'hex'), await accountFieldsIn(Buffer.from(state, 'hex'))),
      governance: { approvals: 1, policyBar: null, seatBar: 1, vaultThresholds: [] }
    });
    expect(accountCarries(await labelOnAccount(ACCOUNT, async () => state), label)).toBe(true);
    /* RED WHEN: a different label is taken as the one asked about. */
    expect(accountCarries(await labelOnAccount(ACCOUNT, async () => state), companyLabelOf(TRAILING_ZEROS))).toBe(
      false
    );
    /* RED WHEN: a failed or empty read lets a screen proceed. */
    const none = await labelOnAccount(ACCOUNT, async () => null);
    expect(none).toEqual({ of: 'no-account' });
    expect(accountCarries(none, label)).toBe(false);
    const failed = await labelOnAccount(ACCOUNT, async () => {
      throw new Error('offline');
    });
    expect(failed.of).toBe('unreadable');
    expect(accountCarries(failed, label)).toBe(false);
    const garbage = await labelOnAccount(ACCOUNT, async () => 'abcd');
    expect(garbage.of).toBe('unreadable');
    /* And a label is never read as the account to look at. */
    const asked: string[] = [];
    const refused = await labelOnAccount(notAnAccount(label), async (a) => {
      asked.push(a);
      return state;
    });
    expect(refused.of).toBe('unreadable');
    expect(asked).toEqual([]);
  });
});

describe('WHO HOLDS THE ACCOUNT, READ OFF IT IN THE SAME ANSWER AS ITS LABEL', () => {
  /* A committee key: the public half of a schnorr key, as the chain holds it. */
  const key = (n: number): string => Buffer.from(schnorr.getPublicKey(new Uint8Array(32).fill(n))).toString('hex');
  /* The deployed account's state, with a committee put on it the way a handover leaves one. */
  const heldBy = async (keys: string[], threshold: number): Promise<Uint8Array> => {
    const state = ContractState.deserialize(await deployedState(LABEL_BYTES));
    state.maintenanceAuthority = new ContractMaintenanceAuthority(
      keys.map((value) => ({ tag: 'schnorr' as const, value })),
      threshold,
      1n
    );
    return state.serialize();
  };

  it("reads the committee and its threshold from the account's own maintenance authority", async () => {
    const keys = [key(1), key(2)];
    const seats = seatsInAccountState(...(await bytesAndFields(heldBy(keys, 2))));
    /* RED WHEN: the committee or the threshold is read from anywhere but the account's maintenance authority. */
    expect(seats.committee).toEqual(keys.map((value) => ({ tag: 'schnorr', value })));
    expect(seats.threshold).toBe(2);
  });

  it("reads every seat the account holds now, from the contract's own set of seated leaves", async () => {
    const founder = privateStateFor(1);
    const contract = new Contract<AccountPrivateState>(witnesses);
    const { currentContractState } = await contract.initialState(
      createConstructorContext(founder, '0'.repeat(64)),
      leafOfDevice(founder),
      LABEL_BYTES,
      FIRST_PAY_KEY_COMMITMENT
    );
    const leaves = ledger(currentContractState.data).signerLeaves;
    /* RED WHEN: the field read is not the contract's set of seated leaves, or a seat is read with any other bytes. */
    const seated = [...leaves].map((l: Uint8Array) => Buffer.from(l).toString('hex'));
    expect(seated).toEqual([Buffer.from(leafOfDevice(founder)).toString('hex')]);
    expect(seatsInAccountState(...(await bytesAndFields(heldBy([key(1)], 1)))).seats).toEqual(seated);
  });

  it('what the account asks for that cannot be read is said to be so, and holds back neither its label nor its seats', async () => {
    const state = Buffer.from(await heldBy([key(3)], 1)).toString('hex');
    const read = await labelOnAccount(
      ACCOUNT,
      async () => state,
      async () => 'no key'
    );
    /* RED WHEN: a company nobody can approve for, since one number of its account did not read. */
    expect(accountCarries(read, companyLabelOf(LABEL_BYTES))).toBe(true);
    expect(read).toMatchObject({ seats: { threshold: 1 }, governance: null });
  });

  it('a read of the account carries who holds it, and a state laid out otherwise is no answer', async () => {
    const state = Buffer.from(await heldBy([key(3)], 1)).toString('hex');
    const read = await labelOnAccount(ACCOUNT, async () => state);
    /* RED WHEN: the read that shows the label drops who holds the account. */
    expect(read.of === 'carries' && read.seats?.committee).toEqual([{ tag: 'schnorr', value: key(3) }]);
  });
});

describe('WHO HOLDS A VAULT, READ OFF THE VAULT ITSELF', () => {
  const VAULT = vaultAddressFrom('9a'.repeat(32));
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- the brand cannot be made from text that is no address.
  const notAVault = (text: string): VaultAddress => text as VaultAddress;
  /* The vault's constructor calls no witness; the contract still asks that both exist. */
  const noWitnesses = {
    noteToSpend: (): never => {
      throw new Error('none');
    },
    nonceSecret: (): never => {
      throw new Error('none');
    }
  };
  const key = (n: number): string => Buffer.from(schnorr.getPublicKey(new Uint8Array(32).fill(n))).toString('hex');
  /* The state the real compiled vault's constructor produces for this account, with a committee put on it as a handover leaves one. */
  const vaultState = async (account: string, keys: string[] | null, threshold = 1): Promise<Uint8Array> => {
    const { currentContractState } = await new VaultContract<Record<string, never>>(noWitnesses).initialState(
      createConstructorContext({}, '0'.repeat(64)),
      { bytes: Buffer.from(account, 'hex') }
    );
    const bytes = currentContractState.serialize();
    if (keys === null) return bytes;
    const state = ContractState.deserialize(bytes);
    state.maintenanceAuthority = new ContractMaintenanceAuthority(
      keys.map((value) => ({ tag: 'schnorr' as const, value })),
      threshold,
      1n
    );
    return state.serialize();
  };

  it("reads a vault through the compiled vault's own ledger, every field where its constructor nests it", async () => {
    const bytes = await vaultState(ACCOUNT, [key(1)]);
    /* RED WHEN: a vault is read by its top-level positions, which the compiler nests in groups of fifteen. */
    expect(hexOf((await vaultFieldsIn(bytes)).account.bytes)).toBe(ACCOUNT);
    expect((await vaultInState(VAULT, bytes)).account).toBe(ACCOUNT);
  });

  it("reads the account the vault is pinned to, as the vault's own decoder does, and who holds it", async () => {
    const bytes = await vaultState(ACCOUNT, [key(1), key(2)], 2);
    const bytesZero = await vaultState('00'.repeat(32), null);
    const read = await vaultInState(VAULT, bytes);
    /* RED WHEN: the field read is not the one the vault's constructor writes its account into, or its bytes are read wrong. */
    const { currentContractState } = await new VaultContract<Record<string, never>>(noWitnesses).initialState(
      createConstructorContext({}, '0'.repeat(64)),
      { bytes: Buffer.from(ACCOUNT, 'hex') }
    );
    expect(hexOf(vaultLedger(currentContractState.data).account.bytes)).toBe(ACCOUNT);
    expect(read.account).toBe(ACCOUNT);
    /* RED WHEN: the committee or the threshold is read from anywhere but the vault's own maintenance authority. */
    expect(read.committee).toEqual([key(1), key(2)].map((value) => ({ tag: 'schnorr', value })));
    expect(read.threshold).toBe(2);
    expect(read.vault).toBe(VAULT);
    /* RED WHEN: a vault pinned to no account - its account all zeros - is read as pinned to one. */
    await expect(vaultInState(VAULT, bytesZero)).rejects.toThrow(/not laid out as a company's vault/);
    /* An account whose address ends in zero bytes is read back whole. */
    const trailing = `${'5d'.repeat(30)}0000`;
    expect((await vaultInState(VAULT, await vaultState(trailing, null))).account).toBe(trailing);
  });

  it("reads who holds the vault through the one reader of a contract's authority", async () => {
    const bytes = await vaultState(ACCOUNT, [key(1)], 1);
    const asked = vi.mocked(authorityIn);
    asked.mockClear();
    asked.mockReturnValueOnce(
      Object.freeze({
        committee: Object.freeze([Object.freeze({ tag: 'schnorr', value: key(9) })]),
        threshold: 5,
        counter: 0n
      })
    );
    const read = await vaultInState(VAULT, bytes);
    /* RED WHEN: the wallet reads who holds a vault its own way, so there are two readings of who holds a contract. */
    expect(asked).toHaveBeenCalledTimes(1);
    expect(read.committee).toEqual([{ tag: 'schnorr', value: key(9) }]);
    expect(read.threshold).toBe(5);
  });

  it('refuses a vault whose authority cannot be read, saying what was missing', async () => {
    const bytes = await vaultState(ACCOUNT, [key(1)], 1);
    vi.mocked(authorityIn).mockReturnValueOnce({
      why: "the contract's threshold is not a whole number of at least zero."
    });
    /* RED WHEN: an authority the reader refused is read anyway, or is refused without saying why. */
    await expect(vaultInState(VAULT, bytes)).rejects.toThrow(
      /not laid out as a company's vault: the contract's threshold is not a whole number/
    );
  });

  it('a vault still held by the key it was deployed with reads as that, and an account read as a vault is no answer', async () => {
    const deployedWith = await vaultInState(VAULT, await vaultState(ACCOUNT, [key(7)], 1));
    /* RED WHEN: the temporary key's committee is read as anything but its one key. */
    expect(deployedWith.committee).toEqual([{ tag: 'schnorr', value: key(7) }]);
    expect(deployedWith.threshold).toBe(1);
    /* RED WHEN: a company's account, read as if it were a vault, is taken as one. */
    const account = await deployedState(LABEL_BYTES);
    await expect(vaultInState(VAULT, account)).rejects.toThrow(/not laid out as a company's vault/);
    /* RED WHEN: a contract laid out otherwise - one field fewer than a vault has, its first still an address - is read as a vault. */
    const shorter = ContractState.deserialize(await vaultState(ACCOUNT, [key(1)]));
    const [first, last] = shorter.data.state.asArray()!;
    let group = StateValue.newArray();
    for (const f of last!.asArray()!.slice(0, -1)) group = group.arrayPush(f);
    shorter.data = new ChargedState(StateValue.newArray().arrayPush(first!).arrayPush(group));
    await expect(vaultInState(VAULT, shorter.serialize())).rejects.toThrow(/not laid out as a company's vault/);
  });

  it("A READ THAT FAILS IS NEVER AN ANSWER: no vault, an unreadable answer, and an account in a vault's place", async () => {
    const good = hexOf(await vaultState(ACCOUNT, [key(1)]));
    expect(await vaultOnChain(VAULT, async () => good)).toEqual({
      of: 'read',
      holders: await vaultInState(VAULT, Buffer.from(good, 'hex'))
    });
    /* RED WHEN: an empty, failed or garbled read lets a screen sign. */
    expect(await vaultOnChain(VAULT, async () => null)).toEqual({ of: 'no-vault' });
    expect(
      (
        await vaultOnChain(VAULT, async () => {
          throw new Error('offline');
        })
      ).of
    ).toBe('unreadable');
    expect((await vaultOnChain(VAULT, async () => 'abcd')).of).toBe('unreadable');
    /* RED WHEN: a company's account, read in a vault's place, is read as a vault. */
    expect((await vaultOnChain(VAULT, async () => hexOf(await deployedState(LABEL_BYTES)))).of).toBe('unreadable');
    /* And something that is not an address is never read at all. */
    const asked: string[] = [];
    expect(
      (
        await vaultOnChain(notAVault('co_x'), async (a) => {
          asked.push(a);
          return good;
        })
      ).of
    ).toBe('unreadable');
    expect(asked).toEqual([]);
  });
  it("READS EACH CONTRACT A COMMITTEE ASK NAMES AT THE WALLET'S OWN INDEXER: WHO HOLDS IT, ITS COUNTER, AND THE ACCOUNT A VAULT IS PINNED TO", async () => {
    const account = ContractState.deserialize(await deployedState(LABEL_BYTES));
    account.maintenanceAuthority = new ContractMaintenanceAuthority([{ tag: 'schnorr', value: key(3) }], 1, 6n);
    const accountHex = hexOf(account.serialize());
    const vault = ContractState.deserialize(await vaultState(ACCOUNT, [key(1), key(2)], 2));
    vault.maintenanceAuthority = new ContractMaintenanceAuthority(
      [key(1), key(2)].map((value) => ({ tag: 'schnorr' as const, value })),
      2,
      4n
    );
    const OTHER_VAULT = '9b'.repeat(32);
    const FOREIGN = '9c'.repeat(32);
    const states: Record<string, string | null> = {
      [ACCOUNT]: accountHex,
      [VAULT]: hexOf(vault.serialize()),
      [OTHER_VAULT]: null,
      [FOREIGN]: hexOf(await vaultState('ee'.repeat(32), [key(1)], 1))
    };
    const asked: string[] = [];
    const read = await contractsOnChain(ACCOUNT, [ACCOUNT, VAULT, OTHER_VAULT, FOREIGN, '9d'.repeat(32)], async (a) => {
      asked.push(a);
      if (a === '9d'.repeat(32)) throw new Error('offline');
      return states[a] ?? null;
    });
    expect(asked.sort()).toEqual([ACCOUNT, VAULT, OTHER_VAULT, FOREIGN, '9d'.repeat(32)].sort());
    /* RED WHEN: the counter is not the contract's own, so an update would be signed against a counter the chain does not hold. */
    expect(read.get(ACCOUNT)).toEqual({
      of: 'read',
      committee: [{ tag: 'schnorr', value: key(3) }],
      threshold: 1,
      counter: 6n,
      pinnedTo: null,
      vaults: []
    });
    expect(read.get(VAULT)).toEqual({
      of: 'read',
      committee: [key(1), key(2)].map((value) => ({ tag: 'schnorr', value })),
      threshold: 2,
      counter: 4n,
      pinnedTo: ACCOUNT
    });
    /* RED WHEN: the account a vault is pinned to is not read from the vault, so a foreign vault passes as this company's. */
    expect(read.get(FOREIGN)).toMatchObject({ of: 'read', pinnedTo: 'ee'.repeat(32) });
    /* RED WHEN: no contract, or a failed read, is taken as an answer. */
    expect(read.get(OTHER_VAULT)!.of).toBe('unreadable');
    expect(read.get('9d'.repeat(32))!.of).toBe('unreadable');
    /* RED WHEN: a company's account read at a vault's address is taken as a vault. */
    const swapped = await contractsOnChain(ACCOUNT, [VAULT], async () => accountHex);
    expect(swapped.get(VAULT)!.of).toBe('unreadable');
  });
});

describe('MORE THAN ONE SEAT', () => {
  it("reads every seat of an account that seats two signers, as the account's own decoder lists them", async () => {
    const sim = await AccountSimulator.liveAccount([privateStateFor(1), privateStateFor(2)], 2n);
    const bytes = sim.contractStateForCall.serialize();
    const listed = [...sim.ledger.signerLeaves].map((l: Uint8Array) => hexOf(l)).sort();
    /* RED WHEN: only the first seat is read, or a seat is read with any other bytes. */
    expect(listed).toHaveLength(2);
    expect([...seatsInAccountState(bytes, sim.ledger).seats].sort()).toEqual(listed);
    expect(listed).toEqual([hexOf(leafOfDevice(privateStateFor(1))), hexOf(leafOfDevice(privateStateFor(2)))].sort());
  });
});

describe('WHO HOLDS THE ACCOUNT, ITS OWN THRESHOLD AND THE VAULTS IT HAS ADOPTED', () => {
  it("reads the account's threshold and its adopted vaults as the account's own decoder does", async () => {
    const sim = await AccountSimulator.liveAccount([privateStateFor(1), privateStateFor(2)], 2n);
    /* A vault address ending in a zero byte, which the state holds trimmed. */
    const vaults = [
      Uint8Array.from({ length: 32 }, (_, i) => i + 1),
      Uint8Array.from({ length: 32 }, (_, i) => (i < 31 ? 0x40 + i : 0))
    ];
    for (const v of vaults) await sim.adoptVault(v, [privateStateFor(1), privateStateFor(2)], 391 + v[0]!);
    const bytes = sim.contractStateForCall.serialize();
    const read = holdersInAccountState(bytes, sim.ledger, hexOf(pureCircuits.policyBarKey()));
    /* RED WHEN: the threshold is read from another field, or its trimmed little-endian bytes are read wrong. */
    expect(read.approvals).toBe(Number(sim.ledger.threshold));
    expect(read.approvals).toBe(2);
    /* RED WHEN: the vaults are read from another field, or one is read with any other bytes. */
    expect([...read.adoptedVaults].sort()).toEqual([...sim.ledger.vaults].map((v: Uint8Array) => hexOf(v)).sort());
    expect(read.adoptedVaults).toContain(hexOf(vaults[1]!));
    expect(read.retiredVaults).toEqual([]);
    /* RED WHEN: a vault the account retired is not named, or one adopted again after its retire is named as retired. */
    const [again, gone] = [vaults[0]!, vaults[1]!];
    const { signerLeaves, threshold, thresholds } = sim.ledger;
    const fields = { signerLeaves, threshold, thresholds, vaults: [again], retiredAt: retiredIn([again, gone]) };
    expect(holdersInAccountState(bytes, fields, hexOf(pureCircuits.policyBarKey()))).toMatchObject({
      adoptedVaults: [hexOf(again)],
      retiredVaults: [hexOf(gone)]
    });
    /* And everything a seats read gives is in it, read in the same answer. */
    expect(read.seats).toEqual(seatsInAccountState(bytes, sim.ledger).seats);
  });

  it("reads each vault's own approvals, the approvals a policy change needs, and the seat bar, as the account holds them", async () => {
    const [A, B, C] = [privateStateFor(1), privateStateFor(2), privateStateFor(3)];
    const sim = await AccountSimulator.liveAccount([A, B, C], 2n);
    const vault = Uint8Array.from({ length: 32 }, (_, i) => i + 1);
    await sim.adoptVault(vault, [A, B], 391);
    const barKey = hexOf(pureCircuits.policyBarKey());
    const state = () => sim.contractStateForCall.serialize();
    /* RED WHEN: an account with no policy bar stored is read with one, or with a seat bar other than its threshold. */
    expect(governanceInAccountState(sim.ledger, barKey)).toEqual({
      approvals: 2,
      vaultThresholds: [],
      policyBar: null,
      seatBar: 2
    });
    /* A vault's threshold set above the bar raises the bar the account stores to it. */
    const c = change(0n, 401);
    const payload = pureCircuits.setVaultThresholdPayload(vault, 3n);
    await sim.as(sim.applying(A, c)).propose(payload);
    const id = sim.proposalId(payload, c.salt);
    for (const who of [B, C]) await sim.as(sim.applying(who, c)).approve(id);
    await sim.as(sim.applying(A, c)).setVaultThreshold(vault, 3n, id);
    const read = governanceInAccountState(sim.ledger, barKey);
    /* RED WHEN: the map of thresholds is read from another field, or the policy bar's row is read as a vault's. */
    expect(read.vaultThresholds).toEqual([{ vault: hexOf(vault), threshold: 3 }]);
    expect(read.policyBar).toBe(Number(sim.ledger.thresholds.lookup(pureCircuits.policyBarKey())));
    expect(read.policyBar).toBe(3);
    /* RED WHEN: the seat bar is the threshold alone, below the bar the account holds a seating or a removal to. */
    expect(read.seatBar).toBe(3);
    /* RED WHEN: a read with no key for the policy bar's row reads every row as a vault's and the seat bar as the threshold. */
    expect(() => governanceInAccountState(sim.ledger, '')).toThrow(
      /key the approvals a policy change needs are kept under was not given/
    );
    /* RED WHEN: the wallet's answer is not read under the key the account's own compiled contract makes. */
    const deployed = hexOf(state());
    const label = companyLabelOf(sim.companyLabel());
    const held = await holdersOnChain(
      ACCOUNT,
      label,
      async () => deployed,
      async () => hexOf(await deployHeld(sim.companyLabel()))
    );
    if (held.of !== 'read') throw new Error(`not read: ${JSON.stringify(held)}`);
    expect([held.holders.policyBar, held.holders.seatBar]).toEqual([3, 3]);
  });

  it('a read for an account carrying another label is not an answer, and no account is not unreadable', async () => {
    const state = hexOf(await deployHeld(LABEL_BYTES));
    expect(
      (
        await holdersOnChain(
          ACCOUNT,
          companyLabelOf(LABEL_BYTES),
          async () => state,
          async () => state
        )
      ).of
    ).toBe('read');
    /* RED WHEN: the holders of another company's account are handed back for this label. */
    expect(
      (
        await holdersOnChain(
          ACCOUNT,
          companyLabelOf(TRAILING_ZEROS),
          async () => state,
          async () => state
        )
      ).of
    ).toBe('other-label');
    expect(
      await holdersOnChain(
        ACCOUNT,
        companyLabelOf(LABEL_BYTES),
        async () => null,
        async () => null
      )
    ).toEqual({ of: 'no-account' });
  });
});

describe("THE FOUNDING SEAT, READ FROM THE ACCOUNT'S DEPLOY AND NEVER FROM WHO HOLDS A SLOT NOW", () => {
  const [F, B, C, D] = [privateStateFor(1), privateStateFor(2), privateStateFor(3), privateStateFor(4)];
  /* The label the simulator's accounts are deployed with. */
  const LABEL = companyLabelOf(COMPANY_LABEL);

  /** A proposal over `payload` raised by `by` under `seed`'s salt (which counts as its approval) and approved by `approvers`; its id and salt. */
  const approved = async (
    sim: AccountSimulator,
    by: typeof F,
    payload: Uint8Array,
    seed: number,
    approvers: (typeof F)[]
  ) => {
    const c = change(0n, seed);
    await sim.as(sim.applying(by, c)).propose(payload);
    const id = sim.proposalId(payload, c.salt);
    for (const a of approvers.filter((d) => d !== by)) await sim.as(a).approve(id);
    return { id, by: sim.applying(by, c) };
  };

  /** The founding signer removed by two of three, and D put into the slot the founding signer left - the first slot - by the two left. */
  const founderReplaced = async (): Promise<AccountSimulator> => {
    const sim = await AccountSimulator.liveAccount([F, B, C], 2n);
    const removal = await approved(sim, F, removalPayloadFor(sim.leafOf(F)), 611, [F, B]);
    await sim.as(removal.by).removeSigner(sim.leafOf(F), removal.id);
    /* D, invited by B and approved by C, takes the first slot from its own wallet. */
    await sim.seatSigner(D, [B, C], 612, true);
    return sim;
  };

  it('THE ONE SEAT THE DEPLOY SEATED IS THE FOUNDING SEAT, AND A DEPLOY OF ANOTHER LABEL OR MORE SEATS IS NO ANSWER', async () => {
    const deploy = await deployHeld(COMPANY_LABEL);
    const deployFields = await accountFieldsIn(deploy);
    /* RED WHEN: the founding seat or its committee key is read from anything but the deploy's one seated leaf and its own committee. */
    expect(foundingInDeployState(deploy, deployFields, LABEL)).toEqual({
      seat: hexOf(leafOfDevice(F)),
      committee: [{ tag: 'schnorr', value: FOUNDING_KEY }]
    });
    /* RED WHEN: a deploy of another company's account names this company's founding signer. */
    expect(() => foundingInDeployState(deploy, deployFields, companyLabelOf(TRAILING_ZEROS))).toThrow(
      /does not carry this company's label/
    );
    /* RED WHEN: a deploy held by no committee names a founding committee, so any entry for the seat would be believed. */
    const unheld = await deployedState(COMPANY_LABEL);
    const unheldFields = await accountFieldsIn(unheld);
    expect(() => foundingInDeployState(unheld, unheldFields, LABEL)).toThrow(/held by no committee/);
    /* RED WHEN: a state with two seats is read as a deploy, so whichever is listed first is taken as the founding signer. */
    const two = await AccountSimulator.liveAccount([F, B], 2n);
    expect(() =>
      foundingInDeployState((two.contractStateForCall as { serialize(): Uint8Array }).serialize(), two.ledger, LABEL)
    ).toThrow(/did not seat exactly one signer/);
  });

  it("A FOUNDER REMOVED AND ANOTHER SEAT IN THE FIRST SLOT: THE FOUNDING SEAT IS STILL THE DEPLOY'S", async () => {
    const sim = await founderReplaced();
    /* The chain as it is now: the founding signer gone, D seated in the founding signer's slot. */
    expect(sim.slotOf(D)).toBe(0n);
    const now = hexOf(sim.contractStateForCall.serialize());
    const deploy = hexOf(await deployHeld(COMPANY_LABEL));
    const read = await holdersOnChain(
      ACCOUNT,
      LABEL,
      async () => now,
      async () => deploy
    );
    if (read.of !== 'read') throw new Error(`not read: ${JSON.stringify(read)}`);
    /* RED WHEN: the founding seat is read as whoever holds the first slot now, or as any seat held now. */
    expect(read.holders.founding).toBe(hexOf(leafOfDevice(F)));
    /* RED WHEN: the founding committee is read as whoever holds the account now rather than whoever the deploy was held by. */
    expect(read.holders.foundingCommittee).toEqual([{ tag: 'schnorr', value: FOUNDING_KEY }]);
    expect(read.holders.seats).not.toContain(read.holders.founding);
    expect([...read.holders.seats].sort()).toEqual([B, C, D].map((d) => hexOf(sim.leafOf(d))).sort());
    /* RED WHEN: an account the indexer holds no deploy for is answered with a founding seat. */
    expect(
      await holdersOnChain(
        ACCOUNT,
        LABEL,
        async () => now,
        async () => null
      )
    ).toEqual({ of: 'unreadable', why: 'the indexer holds no deploy for that account.' });
  });
});

describe('WHETHER THE FOUNDING SEAT HAS SEALED ITS PAY KEY TO ITSELF, READ WITH NO PRESS', () => {
  it('A COMPANY READS SEALED ONLY ONCE ITS FOUNDING SEAT HAS PUBLISHED ITS SEALING KEY AND ITS OWN WRAP', async () => {
    const F = privateStateFor(1);
    const sim = await AccountSimulator.create(F);
    const deploy = hexOf(await deployHeld(COMPANY_LABEL));
    const sealedNow = async (): Promise<boolean | undefined> => {
      const now = hexOf(sim.contractStateForCall.serialize());
      const read = await holdersOnChain(
        ACCOUNT,
        companyLabelOf(COMPANY_LABEL),
        async () => now,
        async () => deploy
      );
      if (read.of !== 'read') throw new Error(`not read: ${JSON.stringify(read)}`);
      return read.foundingSealed;
    };
    /* RED WHEN: a deployed account whose founding seat has sealed nothing reads as a finished company. */
    expect(await sealedNow()).toBe(false);
    const own = sealingKeyPairOf(new Uint8Array(32).fill(7));
    await sim.as(F).sealToSeat({ sealingKey: own.publicKey });
    /* RED WHEN: the founding seat's sealing key alone, with no wrap of the pay key, reads as sealed. */
    expect(await sealedNow()).toBe(false);
    const leaf = sim.leafOf(F);
    const wrap = sealPayKeyTo({
      account: sim.address.toLowerCase(),
      seat: toHex(leaf),
      key: toHex(PAY_RECORD_KEY),
      sealingKey: own.publicKey
    });
    await sim.as(F).sealToSeat({ recipient: leaf, wrap });
    /* RED WHEN: the founding seat's key and its own wrap on the chain do not read as sealed. */
    expect(await sealedNow()).toBe(true);
  });

  it('A COMPANY STAYS SEALED ONCE ITS FOUNDING SEAT, HAVING SEALED, IS REMOVED', async () => {
    const [F, B, C] = [privateStateFor(1), privateStateFor(2), privateStateFor(3)];
    const sim = await foundedAndSealed([F, B, C]);
    await seatLeaves(sim, F, [B, C]);
    const read = await holdersOnChain(
      ACCOUNT,
      companyLabelOf(COMPANY_LABEL),
      async () => hexOf(sim.contractStateForCall.serialize()),
      async () => hexOf(await deployHeld(COMPANY_LABEL))
    );
    if (read.of !== 'read') throw new Error(`not read: ${JSON.stringify(read)}`);
    /* RED WHEN: the founding seat's removal, which drops its key and wrap, reads the company as unsealed again. */
    expect(read.foundingSealed).toBe(true);
  });
});

describe("THE INDEXER'S ANSWERS, READ AS WHAT THEY ARE", () => {
  const answering =
    (body: unknown): typeof fetch =>
    async () =>
      new Response(JSON.stringify(body), { status: 200 });
  const withFetch = async <T>(f: typeof fetch, run: () => Promise<T>): Promise<T> => {
    const was = globalThis.fetch;
    globalThis.fetch = f;
    try {
      return await run();
    } finally {
      globalThis.fetch = was;
    }
  };

  it('AN EMPTY STATE IS NO CONTRACT, NOT AN UNREADABLE ONE', async () => {
    /* RED WHEN: an action that left no state is read as a state that will not read, so a screen says to wait where nothing is there. */
    expect(
      await withFetch(answering({ data: { contract: { state: '' } } }), () =>
        fromIndexerAt('https://indexer.example')(accountAddressFrom('ab'.repeat(32)))
      )
    ).toBeNull();
    expect(
      await withFetch(answering({ data: { contract: { state: '' } } }), () =>
        vaultOnChain(vaultAddressFrom('9a'.repeat(32)), fromIndexerAt('https://indexer.example'))
      )
    ).toEqual({ of: 'no-vault' });
    /* And a state that is not hex is still refused. */
    await expect(
      withFetch(answering({ data: { contract: { state: 'zz' } } }), () =>
        fromIndexerAt('https://indexer.example')(accountAddressFrom('ab'.repeat(32)))
      )
    ).rejects.toThrow(/not a state/);
  });

  it("THE DEPLOY IS READ AS THE ACCOUNT'S ONE DEPLOY ACTION, AND ANYTHING ELSE IS NO DEPLOY", async () => {
    const read = () => deployFromIndexerAt('https://indexer.example')(accountAddressFrom('ab'.repeat(32)));
    let asked = '';
    const asking =
      (body: unknown): typeof fetch =>
      async (_u, init) => {
        asked = String(init?.body);
        return new Response(JSON.stringify(body), { status: 200 });
      };
    /* RED WHEN: the read asks for anything but the contract's deploy action, so a call's or an update's state is taken as the deploy's. */
    expect(await withFetch(asking({ data: { contract: { actions: [{ state: 'abcd' }] } } }), read)).toBe('abcd');
    expect(JSON.parse(asked).query).toMatch(/actions\(type: DEPLOY, limit: 1\) \{ state \}/);
    /* RED WHEN: no contract is read as a deploy, or none or two deploy actions are read as one. */
    expect(await withFetch(answering({ data: { contract: null } }), read)).toBeNull();
    await expect(withFetch(answering({ data: { contract: { actions: [] } } }), read)).rejects.toThrow(/one deploy/);
    await expect(
      withFetch(answering({ data: { contract: { actions: [{ state: 'ab' }, { state: 'cd' }] } } }), read)
    ).rejects.toThrow(/one deploy/);
    await expect(withFetch(answering({ data: { contract: { actions: [{ state: 'zz' }] } } }), read)).rejects.toThrow(
      /not a state/
    );
    await expect(withFetch(answering({ errors: [{ message: 'no' }] }), read)).rejects.toThrow(
      'the indexer refused the read.'
    );
  });

  it('AN INDEXER THAT FAILS, REFUSES OR ANSWERS WITH NOTHING IS NEVER A LABEL', async () => {
    const read = () => fromIndexerAt('https://indexer.example')(accountAddressFrom('ab'.repeat(32)));
    const status =
      (code: number): typeof fetch =>
      async () =>
        new Response('{}', { status: code });
    /* RED WHEN: an answer the indexer marked as failed is read as a state. */
    await expect(withFetch(status(502), read)).rejects.toThrow('the indexer answered 502.');
    /* RED WHEN: an answer carrying errors is read past them. */
    await expect(
      withFetch(answering({ errors: [{ message: 'no' }], data: { contract: { state: 'abcd' } } }), read)
    ).rejects.toThrow('the indexer refused the read.');
    /* RED WHEN: no contract at the address is read as an unreadable one, or as a state. */
    expect(await withFetch(answering({ data: { contract: null } }), read)).toBeNull();
    /* RED WHEN: a state that is not a string is taken as one. */
    await expect(withFetch(answering({ data: { contract: { state: 12 } } }), read)).rejects.toThrow(/not a state/);
    /* And through the label reader, a failure is unreadable and never a label. */
    const label = await withFetch(status(500), () => labelOnAccount(ACCOUNT, fromIndexerAt('https://indexer.example')));
    expect(label).toEqual({ of: 'unreadable', why: 'the indexer answered 500.' });
  });
});

describe('A LABEL ENTRY THAT HOLDS ZERO', () => {
  it('IS NO LABEL, NEVER THE LABEL OF ALL ZEROES', async () => {
    /* The constructor refuses a zero label, so the entry is answered as zero by a stand-in for the account's fields. */
    const zeroed = anAccountLedger({ signerRoles: { member: () => true, lookup: () => new Uint8Array(32) } });
    /* RED WHEN: an entry written as zero is read as a company's label. */
    expect(labelInAccountState(zeroed)).toBeNull();
  });
});

describe('WHAT THE ACCOUNT RECORDS ABOUT PAYMENTS, READ WITH NO PRESS', () => {
  it("reads every pay key epoch's commitment and link, oldest first", () => {
    const epochs = [new Uint8Array(32).fill(1), new Uint8Array(32).fill(2)];
    const fields = anAccountLedger({
      payKeyEpochs: {
        size: () => 2n,
        lookup: (e: bigint) => ({ commitment: epochs[Number(e)]!, earlier: new Uint8Array(32).fill(3 + Number(e)) })
      },
      movements: { member: () => false, size: () => 0n },
      proposals: { [Symbol.iterator]: () => [][Symbol.iterator]() }
    });
    /* RED WHEN: an epoch is left out or read out of order, so a run is checked against a key the company moved off. */
    expect(paymentsInAccountState(fields, []).payKeyCommitments).toEqual(['01'.repeat(32), '02'.repeat(32)]);
    /* RED WHEN: a link is read from another epoch than its own, so a walk back opens the wrong key. */
    expect(paymentsInAccountState(fields, []).payKeyLinks).toEqual(['03'.repeat(32), '04'.repeat(32)]);
  });

  it("reads the account's record of payments from the field the account's own decoder reads it from", async () => {
    const sim = await AccountSimulator.liveAccount([privateStateFor(1), privateStateFor(2)], 2n);
    const asked = ['a1'.repeat(32), 'b2'.repeat(32)];
    /* A new account has paid nobody, holds nothing open and holds the pay key it was founded with. */
    expect(paymentsInAccountState(sim.ledger, asked)).toEqual({
      payKeyCommitments: [hexOf(FIRST_PAY_KEY_COMMITMENT)],
      payKeyLinks: ['00'.repeat(32)],
      payKeyWraps: [],
      held: [],
      heldBefore: [],
      openRounds: [],
      entries: 0
    });
    /* RED WHEN: a state that is not a company's account is read as one that paid nobody. */
    await expect(accountFieldsIn(new Uint8Array([1, 2, 3]))).rejects.toThrow();
  });

  it('READS EVERY PROPOSAL THE ACCOUNT HOLDS OPEN, AND HOW MANY ENTRIES ITS RECORD OF PAYMENTS HOLDS, FROM THE FIELDS THE CONTRACT KEEPS THEM IN', async () => {
    const sim = await AccountSimulator.liveAccount([privateStateFor(1), privateStateFor(2)], 2n);
    await sim.propose(new Uint8Array(32).fill(7));
    await sim.propose(new Uint8Array(32).fill(8));
    const open = [...sim.ledger.proposals].map(([id]) => hexOf(id)).sort();
    expect(open).toHaveLength(2);
    const read = paymentsInAccountState(sim.ledger, ['a1'.repeat(32)]);
    /* RED WHEN: a proposal the account holds open is left out of the read, or one it does not hold is added. */
    expect(read.openRounds).toEqual(open);
    /* RED WHEN: the count of the record's entries is anything but how many the account holds. */
    expect(read.entries).toBe(Number(sim.ledger.movements.size()));
  });

  it('A HOLDERS READ THAT ASKS ABOUT PAYMENTS COUNTS THEM FROM THE ACCOUNT IT READ, AND READS NO VAULT FOR THEM', async () => {
    const state = hexOf(await deployHeld(LABEL_BYTES));
    const reads: string[] = [];
    const read = await holdersOnChain(
      ACCOUNT,
      companyLabelOf(LABEL_BYTES),
      async (at) => {
        reads.push(at);
        return state;
      },
      async () => state,
      true
    );
    expect(read.of === 'read' && read.payments?.([]).entries).toBe(0);
    /* RED WHEN counting payments reads anything beyond the account itself. */
    expect(reads).toEqual([ACCOUNT]);
  });

  it('THE ENTRIES ASKED ARE LOOKED UP IN THE ACCOUNT THIS ONE REPLACES TOO, FROM THAT ACCOUNT, AND ONE NOT ON THE CHAIN IS NO ANSWER', async () => {
    const asked = ['a1'.repeat(32), 'b2'.repeat(32)];
    const fields = anAccountLedger({
      payKeyEpochs: { size: () => 0n },
      movements: { member: () => false, size: () => 0n },
      proposals: { [Symbol.iterator]: () => [][Symbol.iterator]() }
    });
    const before = anAccountLedger({ movements: { member: (e: Uint8Array) => hexOf(e) === asked[1] } });
    /* RED WHEN: an entry asked is not looked up in the account this one replaces. */
    expect(paymentsInAccountState(fields, asked, before)).toMatchObject({ held: [], heldBefore: [asked[1]] });
    const reads: string[] = [];
    const state = hexOf(await deployHeld(LABEL_BYTES));
    const read = async (address: string) => {
      reads.push(address);
      return state;
    };
    /* RED WHEN: an account that replaces none is read as replacing the all-zero address. */
    await expect(predecessorFieldsOf(anAccountLedger({ predecessor: new Uint8Array(32) }), read)).resolves.toBeNull();
    expect(reads).toEqual([]);
    const replaced = new Uint8Array(32).fill(0xab);
    /* RED WHEN: the account's own state, or another address, is read in place of the one it replaces. */
    await expect(predecessorFieldsOf(anAccountLedger({ predecessor: replaced }), read)).resolves.toBeTruthy();
    expect(reads).toEqual(['ab'.repeat(32)]);
    /* RED WHEN: an account this one replaces that is not on the chain is taken as one that paid nobody. */
    await expect(predecessorFieldsOf(anAccountLedger({ predecessor: replaced }), async () => null)).rejects.toThrow(
      /replaces is not on the chain/u
    );
  });

  it('A HOLDERS READ THAT ASKS ABOUT PAYMENTS ANSWERS THEM IN THE SAME READ, AND ONE THAT DOES NOT ANSWERS NOTHING ABOUT THEM', async () => {
    const state = hexOf(await deployHeld(LABEL_BYTES));
    const asked = ['c3'.repeat(32)];
    const withPayments = await holdersOnChain(
      ACCOUNT,
      companyLabelOf(LABEL_BYTES),
      async () => state,
      async () => state,
      true
    );
    /* RED WHEN: the payments asked about are dropped from the answer, or read from another state than the holders. */
    expect(withPayments.of === 'read' && withPayments.payments?.(asked)).toMatchObject({
      payKeyCommitments: [hexOf(FIRST_PAY_KEY_COMMITMENT)],
      held: []
    });
    const without = await holdersOnChain(
      ACCOUNT,
      companyLabelOf(LABEL_BYTES),
      async () => state,
      async () => state
    );
    /* RED WHEN: a read nobody asked payments of says anything about them. */
    expect(without.of === 'read' && 'payments' in without).toBe(false);
  });
});

describe('WHAT THE ACCOUNT HOLDS UNDER ENTRIES OF ITS MAP OF ROLES, READ WITH NO PRESS', () => {
  it('reads each entry asked from the field the contract keeps its map of roles in, the thirty-two bytes it holds or nothing, in the order asked', async () => {
    const NOT_HELD = 'c3'.repeat(32);
    for (const label of [LABEL_BYTES, TRAILING_ZEROS]) {
      const state = await deployedState(label);
      /* The constructor writes the company's label under its entry: an entry the contract itself wrote. */
      const read = rolesInAccountState(await accountFieldsIn(state), [NOT_HELD, COMPANY_LABEL_ENTRY]);
      /* RED WHEN: an entry is read from another field, its value is cut short where it ends in zeroes, or the order asked is not kept. */
      expect(read).toEqual([
        { key: NOT_HELD, value: null },
        { key: COMPANY_LABEL_ENTRY, value: hexOf(label) }
      ]);
    }
    /* RED WHEN: a state that is not a company's account is read as one holding nothing. */
    await expect(accountFieldsIn(new Uint8Array([1, 2, 3]))).rejects.toThrow();
  });

  it('A HOLDERS READ THAT ASKS ABOUT ENTRIES ANSWERS THEM IN THE SAME READ, AND ONE THAT DOES NOT ANSWERS NOTHING ABOUT THEM', async () => {
    const state = hexOf(await deployHeld(LABEL_BYTES));
    const read = await holdersOnChain(
      ACCOUNT,
      companyLabelOf(LABEL_BYTES),
      async () => state,
      async () => state,
      undefined,
      [COMPANY_LABEL_ENTRY]
    );
    /* RED WHEN: the entries asked about are dropped from the answer, or read from another state than the holders. */
    expect(read).toMatchObject({ of: 'read', roles: [{ key: COMPANY_LABEL_ENTRY, value: hexOf(LABEL_BYTES) }] });
    expect(read.of === 'read' && 'payments' in read).toBe(false);
    const both = await holdersOnChain(
      ACCOUNT,
      companyLabelOf(LABEL_BYTES),
      async () => state,
      async () => state,
      true,
      [COMPANY_LABEL_ENTRY]
    );
    expect(both).toMatchObject({ of: 'read', roles: [{ key: COMPANY_LABEL_ENTRY }] });
    expect(both.of === 'read' && both.payments?.(['a1'.repeat(32)])).toMatchObject({ held: [] });
    const without = await holdersOnChain(
      ACCOUNT,
      companyLabelOf(LABEL_BYTES),
      async () => state,
      async () => state
    );
    /* RED WHEN: a read nobody asked entries of says anything about them. */
    expect(without.of === 'read' && 'roles' in without).toBe(false);
  });
});
