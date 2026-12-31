import * as runtime from '@midnight-ntwrk/compact-runtime';
import { signatureVerifyingKey, signingKeyFromBip340 } from '@midnightntwrk/ledger-v9';
import { sha256 } from '@noble/hashes/sha2.js';
import * as VaultModule from 'vaults-contracts/vault';
import { toHex } from 'vaults-core/core/crypto.js';
import { VAULT_CIRCUITS } from 'vaults-core/midnight/vault-contract.js';
import { keyFileAround } from 'vaults-core/testing/an-operation-holding.js';
import { accountAddressFrom } from 'vaults-core/testing/branded-ids.js';
import { type ActionTaken, type ChainOfActions, readerOver, socketOver } from 'vaults-core/testing/served-state.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { workerDepsWith } from './testing/a-worker-built-with-only-what-a-test-hands-it.js';
import { vaultAsDeployed } from './vault-as-deployed.js';
import { heldFromItsFirstTransactionOrThrow } from './vault-born-held-here.js';
import { vaultChainSourceAt } from './vault-on-chain-here.js';
import { ACCOUNT, aVault, INDEXER, KEY, VAULT } from './vault-on-chain-here.test-support.js';

/* The wallet's indexer, over states the contract runtime wrote: its reader and its subscription answer from one chain. */
const chain = vi.hoisted((): { held: ChainOfActions } => ({ held: {} }));
vi.mock('./public-data.js', async (original) => ({
  ...(await original<object>()),
  publicDataProviderFor: async () => readerOver(() => chain.held)
}));
const subscribed = socketOver(() => chain.held);
class IndexersSocket {
  constructor(url: string, protocol: string) {
    return subscribed(url, protocol);
  }
}

type Keys = ConstructorParameters<typeof runtime.ContractMaintenanceAuthority>[0];
const OTHER = signatureVerifyingKey(signingKeyFromBip340(new Uint8Array(32).fill(9)));
const keyOf = (circuit: string): Uint8Array => keyFileAround(`the key of ${circuit}`);
const heldBy = (state: runtime.ContractState, keys: Keys, changes = 0n): runtime.ContractState => {
  state.maintenanceAuthority = new runtime.ContractMaintenanceAuthority(keys, keys.length === 0 ? 0 : 1, changes);
  return state;
};
/** This build's vault held by `keys` alone, as its deploy left it or after `changes` of who holds it. */
const vaultHeldBy = (keys: Keys, changes = 0n): runtime.ContractState => {
  const state = heldBy(aVault({ notes: [], started: false }), keys, changes);
  for (const circuit of VAULT_CIRCUITS) {
    const operation = new runtime.ContractOperation();
    operation.verifierKey = keyOf(circuit);
    state.setOperation(circuit, operation);
  }
  return state;
};
const accountHeldBy = (keys: Keys, changes = 0n) => heldBy(new runtime.ContractState(), keys, changes);
type State = ActionTaken['state'];
const deployed = (height: number, state: State): ActionTaken => ({ kind: 'ContractDeploy', height, state });
const changed = (height: number, state: State): ActionTaken => ({ kind: 'ContractUpdate', height, state });
const called = (height: number, state: State): ActionTaken => ({ kind: 'ContractCall', height, state });
/** A vault made at block 5 with nothing done to it since, and the account as it stood then. */
const madeAndLeft = (vault: State, account: State | null): ChainOfActions => ({
  [VAULT]: [deployed(5, vault)],
  ...(account === null ? {} : { [ACCOUNT]: [deployed(1, account)] })
});
/* A build that carries the digests of those keys: the worker is handed no key and nothing to fetch one with. */
const expectedVk = Object.fromEntries(VAULT_CIRCUITS.map((c) => [c, toHex(sha256(keyOf(c)))]));
const deps = workerDepsWith({ vault: { ...VaultModule, expectedVk } });
const goesIn = () =>
  heldFromItsFirstTransactionOrThrow(
    {
      account: accountAddressFrom(ACCOUNT),
      indexer: async () => INDEXER,
      builder: {
        vaultAsDeployed: async (asked) => ({
          refusal: await vaultAsDeployed(deps, asked, vaultChainSourceAt(asked.indexer))
        })
      }
    },
    VAULT
  );
const stopOf = (): Promise<string> =>
  goesIn().then(
    () => 'money goes in',
    (e: unknown) => String(e)
  );
const NOT_THE_COMPANYS = /^Error: No money goes into this vault: this is not a vault this company can use: /u;
const TRY_AGAIN =
  /could not read who held this vault when it was made \(.+\), so no money goes in\. Nothing was sent and no money moved\. Try again in a minute\.$/u;

describe('WHETHER MONEY GOES INTO A VAULT, READ OFF THE BYTES AN INDEXER SERVES', () => {
  beforeEach(() => {
    vi.stubGlobal('WebSocket', IndexersSocket);
  });
  afterEach(() => {
    chain.held = {};
    vi.unstubAllGlobals();
  });

  it("LETS MONEY INTO A VAULT HELD FROM ITS FIRST TRANSACTION BY THE ACCOUNT'S SUPER ADMINS OF THAT BLOCK", async () => {
    chain.held = madeAndLeft(vaultHeldBy([KEY]), accountHeldBy([KEY]));
    /* RED WHEN: a state is handed on as served, which has no authority to read, and every good vault is refused. */
    expect(await stopOf()).toBe('money goes in');
  });

  it('A VAULT MADE BEFORE A CHANGE OF SUPER ADMINS STILL TAKES MONEY, HOWEVER MANY CHANGES AND CALLS CAME SINCE', async () => {
    const account = [
      deployed(1, accountHeldBy([KEY])),
      changed(8, accountHeldBy([OTHER], 1n)),
      changed(20, accountHeldBy([KEY, OTHER], 2n))
    ];
    const made = deployed(5, vaultHeldBy([KEY]));
    const once = changed(9, vaultHeldBy([OTHER], 1n));
    const twice = changed(21, vaultHeldBy([KEY, OTHER], 2n));
    /* RED WHEN: the vault's or the account's holders are read at the vault's newest action, as the indexer's own reads of a deploy
     * answer them, so every deposit is refused until the next call reaches the vault. */
    for (const since of [
      [once],
      [once, twice],
      [once, twice, called(22, vaultHeldBy([KEY, OTHER], 2n))],
      [called(6, vaultHeldBy([KEY])), once]
    ]) {
      chain.held = { [VAULT]: [made, ...since], [ACCOUNT]: account };
      expect(await stopOf(), since.map((a) => a.kind).join(', ')).toBe('money goes in');
    }
  });

  it('REFUSES A VAULT OTHER KEYS HELD FIRST, THOUGH IT WAS CHANGED SINCE TO THE HOLDERS THE COMPANY HAS NOW', async () => {
    const account = [deployed(1, accountHeldBy([KEY]))];
    const theirs = deployed(5, vaultHeldBy([OTHER]));
    const madeOurs = changed(9, vaultHeldBy([KEY], 1n));
    for (const actions of [
      [theirs, madeOurs],
      [theirs, madeOurs, called(10, vaultHeldBy([KEY], 1n))],
      /* Changed in the very block it was made in, which the chain serves as the state after both. */
      [deployed(5, vaultHeldBy([KEY], 1n)), changed(5, vaultHeldBy([KEY], 1n))]
    ]) {
      chain.held = { [VAULT]: actions, [ACCOUNT]: account };
      /* RED WHEN: a vault is judged by who holds it after a change, so whoever made it can still spend from it with its first secret. */
      expect(await stopOf()).toMatch(/held from its first transaction by the company's committee/u);
    }
  });

  it('A DEPLOY WHOSE TRANSACTION FAILED MADE NOTHING, SO THE VAULT IS JUDGED BY THE ONE THAT LANDED', async () => {
    const good = madeAndLeft(vaultHeldBy([KEY]), accountHeldBy([KEY]));
    const failed: ActionTaken = { ...deployed(0, vaultHeldBy([KEY])), failed: true };
    chain.held = { ...good, [VAULT]: [failed, ...good[VAULT]!] };
    /* RED WHEN: a failed deploy's block is taken as the one the vault was made in, where the company had no account yet. */
    expect(await stopOf()).toBe('money goes in');
  });

  it('REFUSES A VAULT SOMEBODY ELSE HELD FIRST, AND ONE MADE WHILE NO SUPER ADMIN HELD THE ACCOUNT', async () => {
    chain.held = madeAndLeft(vaultHeldBy([OTHER]), accountHeldBy([KEY]));
    /* RED WHEN: who held the vault first is not compared with the account's super admins of that block. */
    expect(await stopOf()).toMatch(/held from its first transaction by the company's committee/u);
    expect(await stopOf()).toMatch(NOT_THE_COMPANYS);
    for (const account of [null, accountHeldBy([])]) {
      chain.held = madeAndLeft(vaultHeldBy([KEY]), account);
      const said = await stopOf();
      /* RED WHEN: an account that was not there, or that nobody held, is told as a read to try again. */
      expect(said).toMatch(NOT_THE_COMPANYS);
      expect(said).toMatch(/was not on the chain, held by its super admins, when this vault was made/u);
      expect(said).not.toMatch(/Try again/u);
    }
  });

  it('REFUSES A VAULT WHOSE CIRCUIT IS OF NO BUILD OF OURS, AND ONE WITH A CIRCUIT TOO MANY, BY THE DIGESTS ALONE', async () => {
    const operation = new runtime.ContractOperation();
    operation.verifierKey = keyFileAround('a key nobody compiled');
    const swapped = vaultHeldBy([KEY]);
    swapped.setOperation('payout', operation);
    chain.held = madeAndLeft(swapped, accountHeldBy([KEY]));
    /* RED WHEN: a vault that would pay out on a stranger's proof is paid into. */
    expect(await stopOf()).toMatch(/its 'payout' circuit is not the one/u);
    const more = vaultHeldBy([KEY]);
    more.setOperation('drain', operation);
    chain.held = madeAndLeft(more, accountHeldBy([KEY]));
    /* RED WHEN: a way out of the vault that this product never made goes unseen. */
    expect(await stopOf()).toMatch(/it has circuits other than the vault's own/u);
  });

  it('SAYS TO TRY AGAIN, AND NEVER THAT THE VAULT CANNOT BE USED, WHERE WHAT WAS SERVED CANNOT BE READ', async () => {
    const noState = { serialize: () => new Uint8Array([1, 2, 3]) };
    for (const held of [
      madeAndLeft(vaultHeldBy([KEY]), noState),
      madeAndLeft(noState, accountHeldBy([KEY])),
      /* RED WHEN: a contract whose history does not begin with a deploy is judged by whatever it begins with. */
      { [VAULT]: [changed(5, vaultHeldBy([KEY]))], [ACCOUNT]: [deployed(1, accountHeldBy([KEY]))] }
    ]) {
      chain.held = held;
      const said = await stopOf();
      expect(said).toMatch(TRY_AGAIN);
      expect(said).not.toMatch(/a vault this company can use/u);
    }
  });

  it('A STATE WITH NO AUTHORITY TO READ IS A READ THAT FAILED, WHOSEVER IT IS', async () => {
    const good = { vault: vaultHeldBy([KEY]), account: accountHeldBy([KEY]) };
    const unread = { serialize: () => new Uint8Array(), balance: new Map(), maintenanceAuthority: undefined };
    const asked = { vault: VAULT, account: ACCOUNT, holders: 'at-its-deploy' as const };
    const judged = (vault: typeof unread | runtime.ContractState, account: typeof unread | runtime.ContractState) =>
      vaultAsDeployed(deps, asked, {
        contractState: async () => vault,
        deployState: async () => vault,
        stateWhenDeployed: async () => account
      });
    expect(await judged(good.vault, good.account)).toBeNull();
    /* RED WHEN: an authority that could not be read is taken for one held by nobody, or by somebody else. */
    await expect(judged(good.vault, unread)).rejects.toThrow(
      "what the network indexer served for the company's account could not be understood"
    );
    await expect(judged(unread, good.account)).rejects.toThrow(
      'what the network indexer served for this vault could not be understood'
    );
  });
});
