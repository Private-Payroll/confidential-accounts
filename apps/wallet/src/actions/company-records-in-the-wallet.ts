/*
 * THE COMPANY'S RECORDS EVERY PAYMENT ACTION READS, IN THE WALLET, with the pure circuits it computes with and which
 * of a run's leaves the account already records as paid.
 */
import { NETWORK } from 'midnight-identity/network';
import { type AssetRegistry, assets as theAssets } from 'vaults-core/core/assets.js';
import { fromHex, type Hex, signingPublicKeyOf, toHex } from 'vaults-core/core/crypto.js';
import type { PaymentsAmong } from 'vaults-core/core/ledger.js';
import type { SealedProposal } from 'vaults-core/core/types.js';
import type { NetworkName } from 'vaults-core/midnight/network.js';
import { openOneOff } from 'vaults-core/midnight/one-off-record.js';
import { buildOneOffRun, type DetailsOfKind } from 'vaults-core/midnight/payout-tree.js';
import { detailsOfKind } from 'vaults-core/midnight/vault-details.js';
import { withCompanyKeys } from 'vaults-web-shared/governed-call-on-device.js';
import { HttpCompanyRecordStore } from 'vaults-web-shared/http-company-record-store.js';
import { readPeopleHere } from 'vaults-web-shared/people-read-here.js';
import { firstFiledThrough } from 'vaults-web-shared/roster-through-the-view.js';
import type { CompanyRecordsHere } from 'vaults-web-shared/run-rebuilt-here.js';
import { readsJoinedIn } from 'vaults-web-shared/sealed-store-reach.js';
import { signedClaimRefusal } from 'vaults-web-shared/signed-claim-refusal.js';
import { type TreeKept } from 'vaults-web-shared/tree-kept-here.js';
import { treeKeptHere } from 'vaults-web-shared/tree-kept-in-the-browser.js';
import { readVendorsWithKeys } from 'vaults-web-shared/vendors-on-device.js';

import { enteredFor, proposalsInTheView, runsInTheView } from './company-doors-of-the-step.js';
import { type CompanyReach } from './company-reach.js';
import { readEnteringTheirs } from './payees-read-entering.js';
import { policiesInTheWallet } from './policy-doors-in-the-wallet.js';

/** The account's and the vault's pure circuits every payment action computes with, read from the compiled contracts this wallet ships. */
export interface PureCircuits {
  readonly account: CompanyRecordsHere['roundIdentity'] & {
    readonly retrySaltOf: (legRoot: Uint8Array, fresh: Uint8Array) => Uint8Array;
    readonly noVault: () => Uint8Array;
    readonly paidOnceOf: (nonce: Uint8Array) => Uint8Array;
    readonly paidMovementOf: (leaf: Uint8Array) => Uint8Array;
  } & CompanyRecordsHere['payments']['payKeyCircuits'];
  readonly details: DetailsOfKind;
}

let pureLoaded: Promise<PureCircuits> | null = null;
/** The pure circuits, loaded once for every payment action and loaded again only after a failed load. */
export const pureCircuits = (): Promise<PureCircuits> => {
  pureLoaded ??= (async () => {
    const [account, vault] = await Promise.all([import('vaults-contracts/account'), import('vaults-contracts/vault')]);
    return { account: account.pureCircuits, details: detailsOfKind(vault.pureCircuits) };
  })();
  pureLoaded.catch(() => {
    pureLoaded = null;
  });
  return pureLoaded;
};

/** What the records door is read with beyond the company: the currencies, the network payees' addresses are read on, and where this wallet keeps the heads it checked. */
export interface RecordsReach {
  readonly assets?: AssetRegistry;
  readonly network?: NetworkName;
  readonly treeKept?: () => TreeKept;
}

/** The company's records every payment action reads, with the one-off payments' records beside them. */
export type CompanyRecordsInTheWallet = CompanyRecordsHere & {
  readonly oneOffs: NonNullable<CompanyRecordsHere['oneOffs']>;
  readonly proposals: () => Promise<readonly SealedProposal[]>;
};

/** The one records door of every payment action in the wallet: what a check or a payment decides on is read through this
 * wallet's own indexer, or judged as every device judges the service's records, never taken on the service's word. */
export function companyRecordsFor(r: CompanyReach, reach: RecordsReach, pure: PureCircuits): CompanyRecordsInTheWallet {
  const registry = reach.assets ?? theAssets;
  const network = reach.network ?? NETWORK;
  const directory = r.judges.directoryHereFor(r.accountId, r.label, r.account, r.companyKeys, r.roster);
  const judge = r.judges.filingJudgeFor(r.accountId, r.label, r.account, r.companyKeys, r.roster);
  const store = new HttpCompanyRecordStore(r.accountId, readsJoinedIn(r.stepView), null, judge);
  return {
    directory,
    people: () =>
      readEnteringTheirs(r, 'person', () =>
        readPeopleHere({
          company: withCompanyKeys({ id: r.accountId, label: r.label }, r.companyKeys),
          view: r.stepView.current(),
          directory,
          network,
          claimRefusal: signedClaimRefusal
        })
      ),
    vendors: () =>
      readEnteringTheirs(r, 'vendor', () =>
        readVendorsWithKeys({ id: r.accountId, label: r.label }, r.companyKeys, {
          view: r.stepView.current(),
          directory,
          network,
          claimRefusal: signedClaimRefusal
        })
      ),
    state: (id) => firstFiledThrough(r.stepView, r.accountId, 'state', id),
    runs: runsInTheView(r),
    ownRuns: {
      own: signingPublicKeyOf(r.seat.signingSecret as Hex),
      keys: r.companyKeys,
      entered: enteredFor(r),
      called: async (key) =>
        (await r.roster()).signers.find((s) => s.signingPublicKey.toLowerCase() === key.toLowerCase())?.name ?? null
    },
    proposals: proposalsInTheView(r),
    roundsOnChain: (chainIds) =>
      r.builder.roundsOnChain({ account: r.account, indexer: r.chain.indexer, chainIds, seat: r.seat.signingSecret }),
    checked: () => (reach.treeKept ?? treeKeptHere)().checked.read(r.accountId),
    payments: {
      paidOnceOf: (nonce) => pure.account.paidOnceOf(nonce),
      paidMovementOf: (leaf) => pure.account.paidMovementOf(leaf),
      read: async (entries) => (await r.paymentRecord())(entries, r.leaf),
      ownPayKey: async (sealed) => r.ownPayKey(sealed),
      payKeyCircuits: pure.account
    },
    roundIdentity: pure.account,
    policy: async () => (await r.roster()).policy,
    registry,
    spendingPolicies: policiesInTheWallet(r),
    oneOffs: {
      at: (kind, id, version) => store.at(kind, id, version),
      keys: r.companyKeys,
      detailsOf: pure.details,
      registry,
      open: openOneOff,
      treeOf: buildOneOffRun
    }
  };
}

export const paidAmongFor =
  (records: CompanyRecordsHere, pure: PureCircuits) =>
  async (leaves: readonly Hex[]): Promise<PaymentsAmong> => {
    const entries = leaves.map((leaf) => toHex(pure.account.paidMovementOf(fromHex(leaf))).toLowerCase());
    const held = new Set((await records.payments.read(entries)).held.map((e) => e.toLowerCase()));
    return { known: true, paid: leaves.filter((_leaf, i) => held.has(entries[i]!)) as Hex[] };
  };
