/**
 * Companies as their founding signer's device leaves them, each with a run drawn and its seat in the directory, and the
 * raise that device sends for it: the run as raised and its proposal, signed by the seat, written down by nothing yet.
 */
import { drawCompanyLabel } from 'midnight-identity/profile/company-label';
import { assets as productAssets, SEED_ASSETS } from 'vaults-core/core/assets.js';
import { type Hex, newWrappingKeypair } from 'vaults-core/core/crypto.js';
import type { SignedProposalFiling } from 'vaults-core/core/proposal-filing.js';
import { type SignedRunFiling, signRunFiling } from 'vaults-core/core/run-filing.js';
import { walletKeyOf } from 'vaults-core/core/stored-keys.js';
import type { RosterEmployee, SealedRun } from 'vaults-core/core/types.js';
import { MidnightCommitments } from 'vaults-core/midnight/commitments.js';
import type { NetworkName } from 'vaults-core/midnight/network.js';
import {
  type ManifestEntry,
  proposalEntry,
  runEntry,
  signManifestEntry
} from 'vaults-core/midnight/record-manifest.js';
import { payeeFor } from 'vaults-core/testing/payees.js';
import { directorySeats } from 'vaults-web-shared/testing/directory-seats.js';

import { AccountService } from '../core/account-service.js';
import type { PostgresStore } from '../db/postgres-store.js';
import type { CompanyWriteScopeOf } from '../db/scopes.js';
import { aLegWrittenDownHere } from '../testing/a-leg-written-down-here.js';
import { aRunDrawnHere, type CompanyHere, payeeHere, payingStateOf } from '../testing/payslips-of-a-run-drawn-here.js';
import { addressOfSlot } from '../testing/wallet-session.js';

/** Whichever asset this build can pay privately; the tests name none. */
const PRIVATE = SEED_ASSETS.find((a) => a.ledger.shielded !== null)!;

/** A company its founding signer made, with one run drawn on their device and kept. */
export interface ACompanyRaising {
  readonly account: string;
  readonly scope: CompanyWriteScopeOf;
  readonly runId: string;
  readonly signer: string;
  readonly signingSecret: Hex;
  readonly here: CompanyHere;
  readonly people: readonly RosterEmployee[];
  readonly address: string | null;
}

/** What a device sends to raise a run: its proposal and the run as raised, both signed by the raising seat. */
export interface ARaise {
  readonly proposal: SignedProposalFiling;
  readonly salt: Hex;
  readonly run: SignedRunFiling;
  readonly entries: readonly ManifestEntry[];
}

/** The person every company here is founded by, signed in from wallet slot `slot`. */
export const aFounder = async (
  store: PostgresStore,
  user: string,
  slot: number,
  network: NetworkName
): Promise<void> => {
  await store.makePerson({
    id: user,
    email: `${user}@example.com`,
    name: user,
    keyBundle: null,
    keyBundleVersion: 0,
    walletKey: walletKeyOf(addressOfSlot(slot, network)),
    createdAt: '2026-09-23T00:00:00.000Z'
  });
};

/** Founds companies on `store` over `ledger`, each with its founder's seat claimed in the directory the chain answers. */
export const companiesThatRaiseRuns = (
  store: PostgresStore,
  ledger: ConstructorParameters<typeof AccountService>[1],
  network: NetworkName
) => {
  const seats = directorySeats();
  const accounts = new AccountService(store, ledger, MidnightCommitments);
  let made = 0;
  const aCompany = async (name: string, user: string): Promise<ACompanyRaising> => {
    made += 1;
    const created = await accounts.create(
      name,
      [{ name: 'Ada', role: 'admin', userId: user }],
      1,
      undefined,
      drawCompanyLabel()
    );
    const account = created.account.id;
    const { scope } = created;
    const company = store.at(scope);
    const rec = (await company.read((reads) => reads.getAccount()))!;
    const seat = created.secrets[0]!;
    await seats.claimOn(company, account, user, seat.signingSecret, 0x60 + made);
    const viewingKey = created.viewingKey as Hex;
    const sealedState = (await ledger.fetch(account, 0))!.sealedState;
    const here: CompanyHere = {
      accountId: account,
      viewingKey,
      label: rec.companyLabel!,
      registry: productAssets,
      ...payingStateOf(sealedState, viewingKey)
    };
    const people = [0, 1].map((i) =>
      payeeHere(here, {
        name: `${name} payee ${i}`,
        email: `p${i}@${name.toLowerCase()}.example`,
        asset: PRIVATE.code,
        baseAmount: BigInt(100 + i) * 1_000_000n,
        address: payeeFor((made * 16 + i + 1).toString(16).padStart(2, '0').repeat(32), network),
        payslipKey: newWrappingKeypair().publicKey,
        keyFrom: null
      })
    );
    const address = rec.contractAddress ?? null;
    const runId = await aRunDrawnHere(company, here, '2026-08', people, address);
    return {
      account,
      scope,
      runId,
      signer: seat.signerId,
      signingSecret: seat.signingSecret as Hex,
      here,
      people,
      address
    };
  };
  return { aCompany, directoryChain: seats.directoryChain };
};

/**
 * The raise `c`'s device makes of its kept run for `vault`, open over `window`: made as the device's raise writes it, and
 * kept nowhere, so the route is what writes it down.
 */
export const theRaiseOf = async (
  store: Pick<PostgresStore, 'at'>,
  c: ACompanyRaising,
  vault: Hex,
  window: { readonly opensAt: bigint; readonly closesAt: bigint }
): Promise<ARaise> => {
  const raised = new Map<string, SealedRun>();
  const kept = store.at(c.scope);
  const made = await aLegWrittenDownHere(
    {
      read: (fn) =>
        kept.read((reads) => fn({ ...reads, getRun: async (id) => raised.get(id) ?? (await reads.getRun(id)) })),
      write: (fn) =>
        kept.write((ops) => fn({ ...ops, putRun: async (r) => raised.set(r.id, r).size, putProposal: async () => 1 }))
    },
    c.here,
    c.runId,
    c.people,
    { ...window, vault, account: c.address, seat: c.signer, signingSecret: c.signingSecret }
  );
  const run = signRunFiling(c.account, raised.get(c.runId)!, c.signingSecret);
  const entries = [runEntry(c.account, run, 1), proposalEntry(c.account, made.filing)].map((e) =>
    signManifestEntry(c.account, e, c.signingSecret)
  );
  return { proposal: made.filing, salt: made.salt, run, entries };
};
