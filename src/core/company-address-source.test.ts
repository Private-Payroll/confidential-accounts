import { drawCompanyLabel } from 'midnight-identity/profile/company-label';
import { openAccount, sealAccount } from 'vaults-core/core/account.js';
import { HEX64 } from 'vaults-core/core/crypto.js';
import { SimulatedCommitments, SimulatedLedger } from 'vaults-core/core/ledger.js';
import type { SealedAccount } from 'vaults-core/core/types.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { partVersionsOf, type PostgresStore } from '../db/postgres-store.js';
import type { CompanyWriteScopeOf } from '../db/scopes.js';
import { freshStore } from '../testing/fresh-store.js';
import { AccountService } from './account-service.js';
import { companyForSession, NoCompanyAddress } from './company-address.js';

/**
 * Whether a company's address came from a chain is recorded beside it, so an address the simulated ledger made
 * (shaped like a real one) is refused by name, unless development says otherwise through the environment.
 */

const world = async () => {
  const store = await freshStore();
  const ledger = new SimulatedLedger(SimulatedCommitments);
  return { store, ledger, accounts: new AccountService(store, ledger, SimulatedCommitments) };
};

const ada = [{ name: 'Ada', role: 'admin' as const, userId: 'usr_1' }];

/** A real deployed address, in the spelling the chain's serialisation produces. */
const DEPLOYED = 'a1'.repeat(32);

/** Writes the account's address and where it came from, on the version of them read. */
const deployed = async (
  store: PostgresStore,
  scope: CompanyWriteScopeOf,
  d: Pick<SealedAccount, 'contractAddress' | 'addressSource'>
) => {
  const kept = (await store.at(scope).read((r) => r.getAccount()))!;
  await store.at(scope).write((ops) => ops.writeDeploy(d, partVersionsOf(kept).deploy));
};

const refusalOf = async (run: () => Promise<unknown>): Promise<NoCompanyAddress> => {
  try {
    await run();
  } catch (e) {
    expect(e).toBeInstanceOf(NoCompanyAddress);
    if (e instanceof NoCompanyAddress) return e;
    throw e;
  }
  throw new Error('should have refused');
};

/* Every block runs as a deployment does unless a test turns development on. */
beforeEach(() => {
  vi.unstubAllEnvs();
  vi.stubEnv('ALLOW_SIMULATED_COMPANY_ADDRESS', '');
});
afterEach(() => {
  vi.unstubAllEnvs();
});

describe('§1 — THE LEDGER SAYS WHERE THE ADDRESS CAME FROM, IN THE SAME VALUE', () => {
  it('A SIMULATED ADDRESS SAYS IT IS SIMULATED, AND LOOKS EXACTLY LIKE A REAL ONE', async () => {
    const { ledger, accounts } = await world();
    const made = await accounts.create('Acme', ada, 1, undefined, drawCompanyLabel());
    const assigned = await ledger.address(made.account.id);

    /* The shape cannot tell them apart, which is why the source is carried. */
    expect(assigned?.value).toMatch(HEX64);
    expect(assigned?.source).toBe('simulated');
  });

  it('THE SOURCE IS WRITTEN ON THE RECORD IN THE SAME BREATH AS THE ADDRESS', async () => {
    const { store, accounts } = await world();
    const made = await accounts.create('Acme', ada, 1, undefined, drawCompanyLabel());

    expect(made.account.addressSource).toBe('simulated');
    /* On the stored record too: this is decided before any viewing key is supplied. */
    expect((await store.at(made.scope).read((r) => r.getAccount()))!.addressSource).toBe('simulated');
  });

  it('AND THE SOURCE SURVIVES A RE-SEAL — dropping it is dropping the guard', async () => {
    /* Put there apart from the write path under test, so a re-seal that writes nothing cannot agree with itself. */
    const { store, accounts } = await world();
    const made = await accounts.create('Acme', ada, 1, undefined, drawCompanyLabel());
    await deployed(store, made.scope, { contractAddress: DEPLOYED, addressSource: 'chain' });
    const rec = (await store.at(made.scope).read((r) => r.getAccount()))!;

    const round = sealAccount(openAccount(rec, made.viewingKey), made.viewingKey, rec.pendingSigners, rec.keyEpoch);
    expect(round.addressSource).toBe('chain');
    expect(round.contractAddress).toBe(DEPLOYED);
  });
});

describe('§2 — A COMPANY WHOSE ADDRESS NO CHAIN ASSIGNED NAMES NO ACCOUNT', () => {
  it('A SIMULATED COMPANY OPENS BY ITS LABEL, AND NAMES NO ACCOUNT TO A WALLET', async () => {
    const { store, accounts } = await world();
    const made = await accounts.create('Acme', ada, 1, undefined, drawCompanyLabel());

    /* Its keys are still the label's, so it opens; it offers a wallet no account to read. */
    const named = await companyForSession(store, made.scope);
    expect(named.label).toBe((await store.at(made.scope).read((r) => r.getAccount()))!.companyLabel);
    /* RED WHEN an address no chain gave is named to a wallet as the account carrying the label. */
    expect(named.account).toBeNull();
  });

  it('A COMPANY WHOSE ADDRESS A CHAIN ASSIGNED IS SERVED, canonically spelled', async () => {
    const { store, accounts } = await world();
    const made = await accounts.create('Acme', ada, 1, undefined, drawCompanyLabel());
    /* Upper-cased: the answer folds case, so two spellings of one company never become two. */
    await deployed(store, made.scope, { contractAddress: DEPLOYED.toUpperCase(), addressSource: 'chain' });

    expect(await companyForSession(store, made.scope)).toEqual({
      label: (await store.at(made.scope).read((r) => r.getAccount()))!.companyLabel,
      account: DEPLOYED
    });
  });

  it('AN ACCOUNT FROM BEFORE THIS FIELD EXISTED NAMES NO ACCOUNT, BECAUSE NOBODY CAN SAY WHAT IT WAS', async () => {
    /* RED WHEN an absent source reads as a chain's: nothing can vouch for an account recorded before the field. */
    const { store, accounts } = await world();
    const made = await accounts.create('Acme', ada, 1, undefined, drawCompanyLabel());
    await deployed(store, made.scope, { contractAddress: DEPLOYED });

    expect((await companyForSession(store, made.scope)).account).toBeNull();
  });

  it("another company's scope names that company, never this one, and a company keeping no account is not found", async () => {
    /* RED WHEN the company is read from anything but the scope its check made. */
    const { store, accounts } = await world();
    const made = await accounts.create('Acme', ada, 1, undefined, drawCompanyLabel());
    const other = await accounts.create('Globex', ada, 1, undefined, drawCompanyLabel());
    expect((await companyForSession(store, made.scope)).label).toBe(made.account.companyLabel);
    expect((await companyForSession(store, other.scope)).label).toBe(other.account.companyLabel);
    const { scope: empty } = await store.makeCompany('acc_keeps_nothing', async () => undefined);
    expect((await refusalOf(() => companyForSession(store, empty))).code).toBe('company-not-yours');
  });
});

describe('§3 — DEVELOPMENT KEEPS WORKING, DELIBERATELY AND NOT BY DEFAULT', () => {
  it('WITH THE SETTING ON, A SIMULATED COMPANY IS SERVED', async () => {
    const { store, accounts } = await world();
    const made = await accounts.create('Acme', ada, 1, undefined, drawCompanyLabel());

    vi.stubEnv('ALLOW_SIMULATED_COMPANY_ADDRESS', '1');
    expect((await companyForSession(store, made.scope)).account).toBe(made.account.contractAddress);
  });

  it('WITH IT OFF THE SAME CALL NAMES NO ACCOUNT — the setting is the only difference', async () => {
    const { store, accounts } = await world();
    const made = await accounts.create('Acme', ada, 1, undefined, drawCompanyLabel());

    vi.stubEnv('ALLOW_SIMULATED_COMPANY_ADDRESS', '1');
    expect((await companyForSession(store, made.scope)).account).toBe(made.account.contractAddress);

    vi.stubEnv('ALLOW_SIMULATED_COMPANY_ADDRESS', '0');
    expect((await companyForSession(store, made.scope)).account).toBeNull();
  });

  it('IT IS NOT A PARAMETER, SO NO REQUEST CAN REACH IT', () => {
    /* No argument can ask to be served anyway, so no route can forward a request field into one. */
    expect(companyForSession.length).toBe(2);
  });
});
