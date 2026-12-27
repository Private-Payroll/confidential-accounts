// A company founded one of one invites a second signer, changes its and a vault's threshold, invites a third and
// withdraws a proposal through the page's own module over this server's routes, every governed call made on a device.
import { type AccountHoldersRead, seatBarOf } from 'midnight-identity/profile/records-key';
import { servedAccountOf, servedProposalsOf } from 'vaults-core/core/company-records-served.js';
import type { Hex } from 'vaults-core/core/crypto.js';
import { openStateRecord } from 'vaults-core/core/founding-state.js';
import type { SeatByAddressChange } from 'vaults-core/core/invitation.js';
import { newSeatBlinding, type SeatOpening } from 'vaults-core/core/seat-opening.js';
import type { SealedProposal } from 'vaults-core/core/types.js';
import type { RecordsAsked } from 'vaults-core/midnight/records-held.js';
import type { SealedCompanyRecord } from 'vaults-core/midnight/sealed-record-wire.js';
import type { DirectoryFiling } from 'vaults-core/midnight/seat-directory.js';
import { policyBarKey } from 'vaults-core/midnight/spending-policy.js';
import { anAddress, theInviteeTakesTheSeat } from 'vaults-core/testing/an-invitee.js';
import { bodyField, bodyList } from 'vaults-core/testing/answer-body.js';
import { accountAddressFrom } from 'vaults-core/testing/branded-ids.js';
import { recordsHereServing } from 'vaults-web-shared/testing/a-device-reads-only-what-a-test-serves.js';
import { leavesOfTheContract, noRetirementOnChain } from 'vaults-web-shared/testing/directory-seats.js';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import type { CompanyWriteScopeOf } from '../db/scopes.js';
import { theTestChain } from '../testing/how-a-test-chain-closed-a-proposal.js';
vi.mock('midnight-identity/network', async (original) =>
  (await import('../testing/a-test-network.js')).aBuildForTheTestNetwork(original)
);
vi.mock('./proposal-relays.js', async (original) =>
  (await import('../testing/how-a-test-chain-closed-a-proposal.js')).relaysOverTheTestChain(original)
);
import type { Server } from 'node:http';

import { type AccountAddress, type CompanyLabel, drawCompanyLabel } from 'midnight-identity/profile/company-label';
import type { GovernanceDoors } from 'vaults-web-shared/company-change-on-device.js';
import type { GovernedCallService } from 'vaults-web-shared/governed-call-on-device.js';
import { governedCallServiceThrough } from 'vaults-web-shared/governed-call-through-the-view.js';
import type { PendingSeat } from 'vaults-web-shared/keyring.js';
import type { OwedDirectoryEntry } from 'vaults-web-shared/keyring-blob.js';
import type { RosterDoors } from 'vaults-web-shared/roster-here.js';
import { standingOnChainHere } from 'vaults-web-shared/run-rebuilt-here.js';
import { signedClaimRefusal } from 'vaults-web-shared/signed-claim-refusal.js';
import { anchoredOver, roundsOnATestChain } from 'vaults-web-shared/testing/record-tree-double.js';
import {
  codeAsksOver,
  listsOver,
  viewOpenedEachTime,
  viewOver,
  writesOver
} from 'vaults-web-shared/testing/writes-over-a-send.js';

import { aDatabaseForTheWholeFile } from '../testing/fresh-store.js';
import { aCompanyMade } from '../testing/scopes-through-their-checks.js';
import { importTheServer, useOnlyTheseSettings } from '../testing/server-under-test.js';

const database = await aDatabaseForTheWholeFile();
useOnlyTheseSettings({
  ALLOW_SIMULATED_COMPANY_ADDRESS: '1',
  DATABASE_URL: database.url,
  SERVE: '0',
  APP_ORIGIN: 'https://payroll.example'
});

const ORIGIN = 'https://payroll.example';

const { MidnightCommitments } = await import('vaults-core/midnight/commitments.js');
const { handInWiring } = await import('../wiring/handed-in.js');
const { versionOf } = await import('../db/postgres-store.js');
const { walletKeyOf } = await import('vaults-core/core/stored-keys.js');
const accountsHere = await import('vaults-core/core/account.js');
const { openAccount, seatAtFounding, companyAtItsFounding, sealAccount, sealState } = accountsHere;
const { newStateBlinding, newAccountId, newSignerId, GENESIS_KEY_EPOCH } = accountsHere;
const { AccountService } = await import('../core/account-service.js');
const { NO_ASSET } = await import('vaults-core/core/assets.js');
const { addressOfSlot, signInWithAWallet } = await import('../testing/wallet-session.js');
const { theNetwork } = await import('../network-setting.js');
const {
  newSigningKeypair,
  newWrappingKeypair,
  newBlinding,
  newSymmetricKey,
  wrapKey,
  signingPublicKeyOf,
  toHex,
  unwrapKey
} = await import('vaults-core/core/crypto.js');
const { storedSignerLeaf } = await import('vaults-core/core/signer-leaf.js');
const { directoryEntryMade } = await import('vaults-core/midnight/seat-directory.js');
const { invitationIdOf, newInvitationToken } = await import('vaults-core/core/invitation.js');
const { invitedAsRaised, invitedLeafOfTheTestChain } = await import('vaults-web-shared/testing/invitation-approved.js');
const { newProposalId } = await import('vaults-core/core/proposal-filing.js');
const { approverRosterFrom, EVERY_RIGHT } = await import('vaults-core/core/vault-approvers.js');
const { signedFoundingState } = await import('vaults-core/core/founding-state.js');
const { scopeOfRole } = await import('vaults-core/core/seat-rights.js');
const { signedFoundingRoster } = await import('vaults-core/core/roster-record.js');
const { signVaultKeys } = await import('vaults-core/core/vault-keys.js');
const { inviteHere } = await import('vaults-web-shared/invitation-on-device.js');
const { openInvitationHere, acceptAsSignerHere, makeSignerCodeHere } =
  await import('vaults-web-shared/invitation-taken-on-device.js');
const { addSignerFromCodeHere } = await import('vaults-web-shared/invitation-by-code.js');
const { FingerprintsDiffer } = await import('vaults-web-shared/seat-request-fingerprint.js');
const { rosterHere } = await import('vaults-web-shared/roster-here.js');
const { admitSignerHere, foldOffersHere, offerVaultKeysHere } = await import('vaults-web-shared/roster-filed-here.js');
const { directoryHere } = await import('vaults-web-shared/vault-page-doors.js');
const { identityFromSecret } = await import('midnight-identity');
const { committeeKeyFor, committeeSigningKeyFor } = await import('midnight-identity/profile/committee-key');
const { aJoinersWallet } = await import('vaults-core/testing/a-joiners-wallet.js');
const { signRecordsKey } = await import('midnight-identity/profile/records-key');
const device = {
  ...(await import('vaults-web-shared/governed-call-on-device.js')),
  ...(await import('vaults-web-shared/company-change-on-device.js')),
  ...(await import('vaults-web-shared/proposal-withdrawn-on-device.js'))
};
const byLink = await import('vaults-web-shared/signer-by-link.js');
const { manifestServiceOf, serviceSource, treeServiceOf } = await import('vaults-web-shared/records-source.js');
const { recordsEnteredFor } = await import('vaults-web-shared/record-entered-here.js');
const { EMPTY_ROOT } = await import('vaults-core/midnight/record-tree.js');
const { companyRecordEntry, proposalEntry, signManifestEntry } =
  await import('vaults-core/midnight/record-manifest.js');
const callsBuilt = await import('vaults-web-shared/governed-call-builder.js');
const { refuseARaiseThatIsNotTheRecordedOne, refuseWhatThisDeviceDidNotOpen } = callsBuilt;
const { recordForOneCall, identityOfAChange, CallNotBuilt } = callsBuilt;
const { pureCircuits } = await import('vaults-contracts/account');
type Doors = GovernanceDoors & { roster: RosterDoors };

const NETWORK = theNetwork();
const SLOTS = { ada: 81, blake: 82, cleo: 83, vic: 84, dora: 85, gil: 86 } as const;
const PEOPLE = ['ada', 'blake', 'cleo', 'vic', 'dora', 'gil'] as const;
type Who = (typeof PEOPLE)[number];
const USERS = {
  ada: 'usr_seats_ada',
  blake: 'usr_seats_blake',
  cleo: 'usr_seats_cleo',
  vic: 'usr_seats_vic',
  dora: 'usr_seats_dora',
  gil: 'usr_seats_gil'
} as const satisfies Record<Who, string>;

const theDouble = await import('../testing/a-company-seats-its-signers-from-a-device.test-support.js');
const { ledger, leaves, sent, closedWith, counted, raisedBy, theDoor, refusedHere } = theDouble;
const { holding, holds, walletOf, entryOf } = theDouble;

/* ── one company, founded one of one before the server starts ─────────────── */

const { store } = database;
for (const who of PEOPLE) {
  await store.makePerson({
    id: USERS[who],
    email: `${who}@seats.example`,
    name: who,
    keyBundle: null,
    keyBundleVersion: 0,
    walletKey: walletKeyOf(addressOfSlot(SLOTS[who], NETWORK)),
    createdAt: '2026-09-25T00:00:00.000Z'
  });
}
const accounts = new AccountService(store, ledger, MidnightCommitments);
/* Ada's company, founded in the one shape every company is founded in, with her seat made for her wallet key. */
const foundedForAWalletKey = async (
  name: string,
  signer: { name: string; role: 'admin'; userId: string },
  walletKey: { tag: string; value: string },
  label: CompanyLabel
) => {
  const scope = MidnightCommitments.allVaults();
  const sk = newSigningKeypair();
  const wk = newWrappingKeypair();
  const { salt, blinding } = newSeatBlinding(walletKey);
  const signerId = newSignerId();
  const leaf = storedSignerLeaf({ signingSecret: sk.secret, blinding, scope }, MidnightCommitments);
  const viewingKey = newSymmetricKey();
  const account = companyAtItsFounding({
    id: newAccountId(),
    name,
    threshold: 1,
    createdAt: new Date().toISOString(),
    signers: [
      seatAtFounding(signerId, signer, { signingPublicKey: sk.publicKey, wrappingPublicKey: wk.publicKey, leaf })
    ],
    wrappedKeys: [{ signerId, ...wrapKey(viewingKey, wk.publicKey) }]
  });
  const stateBlinding = newStateBlinding(MidnightCommitments.assetBlindingOf, `${'2a'.repeat(31)}00`);
  await ledger.open(account.id, {
    signerLeaves: [leaf],
    threshold: 1,
    companyLabel: label,
    assetBlinding: stateBlinding.assetBlinding,
    sealedState: sealState({ entries: [] }, stateBlinding, viewingKey, GENESIS_KEY_EPOCH)
  });
  const assigned = await ledger.address(account.id);
  const onChain = {
    ...account,
    contractAddress: assigned?.value ?? null,
    addressSource: assigned?.source ?? null,
    companyLabel: label,
    wiring: ledger.wiring
  };
  /* Founded with the roster on the account, as the service founds one; filing the roster record takes it off. */
  const scopeMade = await aCompanyMade(store, sealAccount(onChain, viewingKey, []));
  const opening: SeatOpening = {
    publicKey: MidnightCommitments.signerPublicKey(sk.secret).toLowerCase(),
    scope: scope.toLowerCase(),
    blinding,
    walletKey: { tag: walletKey.tag, value: walletKey.value.toLowerCase() },
    salt
  };
  return {
    account: onChain,
    scope: scopeMade,
    viewingKey,
    secrets: [
      { signerId, name: signer.name, signingSecret: sk.secret, wrappingSecret: wk.secret, blinding, scope, opening }
    ]
  };
};
theDoor.open = true;
const SEATS_LABEL = drawCompanyLabel();
const created = await foundedForAWalletKey(
  'Seats',
  { name: 'Ada', role: 'admin', userId: USERS.ada },
  committeeKeyFor(identityFromSecret(new Uint8Array(32).fill(0x41)), SEATS_LABEL) as { tag: string; value: string },
  SEATS_LABEL
);
theDoor.open = false;
const company = created.account.id;
const viewingKey = created.viewingKey as Hex;
const ada = created.secrets[0]!;
/** The label and account address the store holds for `id`; throws when it holds either one without the other. */
const heldAs = async (
  id: string,
  scope: CompanyWriteScopeOf
): Promise<{ label: CompanyLabel; account: AccountAddress }> => {
  const held = await store.at(scope).read((r) => r.getAccount());
  if (!held?.companyLabel || !held.contractAddress) throw new Error(`the store holds no label and address for ${id}`);
  return { label: held.companyLabel, account: accountAddressFrom(held.contractAddress) };
};
const theCompany = store.at(created.scope);
const { label: LABEL, account: ACCOUNT } = await heldAs(company, created.scope);
const ADA_LEAF = created.account.signers[0]?.leafCommitment;
if (typeof ADA_LEAF !== 'string') throw new Error('the founding seat has no leaf');
leaves.set(`${company} ${ada.signerId}`, ADA_LEAF);

/* Each person's wallet signs their directory entry for the key their device files with. */
const APPROVER = scopeOfRole('approver');
/* Blake is invited as an admin, who admits the next signer; the others as approvers. */
const ROLE_OF = { blake: 'admin', cleo: 'approver', dora: 'approver', vic: 'approver' } as const;
const wallets = {
  ada: walletOf(0x41, LABEL, ada.signingSecret as Hex, { seat: ADA_LEAF, opening: ada.opening }),
  /* Each seat is made with the rights its role gives. */
  blake: walletOf(0x42, LABEL),
  cleo: walletOf(0x43, LABEL, undefined, undefined, APPROVER),
  dora: walletOf(0x45, LABEL, undefined, undefined, APPROVER),
  vic: walletOf(0x44, LABEL, undefined, undefined, APPROVER),
  /* Gil joins from a code his own wallet signs, so his entry is filed only from his own device, once he is seated. */
  gil: walletOf(0x46, LABEL)
};
for (const [i, who] of (['ada', 'blake', 'cleo', 'dora', 'vic'] as const).entries()) {
  const w = wallets[who];
  /* Ada's is the founding seat; everybody else's entry carries the invitation her seat raised for them, at their role. */
  const invited =
    who === 'ada'
      ? undefined
      : invitedAsRaised(
          {
            company,
            invitation: invitationIdOf(newInvitationToken()),
            person: USERS[who],
            name: who,
            role: ROLE_OF[who],
            leaf: w.seat as Hex
          },
          wallets.ada.signing.secret as Hex
        );
  await theCompany.write((ops) =>
    ops.fileDirectory({
      company,
      version: i + 1,
      change: {
        kind: 'claim',
        entry: directoryEntryMade({
          company,
          person: USERS[who],
          committeeKey: w.committeeKey,
          signed: entryOf(w, LABEL, ACCOUNT),
          opening: w.opening,
          signingSecret: w.signing.secret,
          viewingKey,
          ...(invited === undefined ? {} : { invited })
        })
      }
    })
  );
}
const adasEntry = (of: string, p: Parameters<typeof proposalEntry>[1]) => [
  signManifestEntry(of, proposalEntry(of, p), wallets.ada.signing.secret as Hex)
];
holds(company, wallets.ada);
/* Ada's founding entry, the first filing of the directory, which her founding device anchored. */
const foundingEntry = (await theCompany.read((r) => r.directoryFilingsOf())).slice(0, 1);
/* Ada's seat files the company's first roster, with the vault keys and records-key statement her wallet signed. */
let foundingRoster: SealedCompanyRecord;
{
  const w = wallets.ada;
  const statement = signRecordsKey(w.identity, LABEL, ACCOUNT, w.companyKey, w.seat);
  const opened = created.account;
  const signers = opened.signers.map((x) =>
    x.id !== ada.signerId
      ? x
      : {
          ...x,
          vaultKeys: signVaultKeys(
            company,
            ada.signerId,
            {
              committeeKey: w.committeeKey,
              recordsKey: statement.recordsKey as Hex,
              recordsKeyStatement: statement.signature as Hex,
              recordsKeySeat: w.seat as Hex
            },
            w.signing.secret
          )
        }
  );
  foundingRoster = signedFoundingRoster(company, { name: opened.name, signers }, viewingKey, w.signing.secret);
  await expect(theCompany.write((ops) => ops.putCompanyRecord(foundingRoster))).resolves.toBeUndefined();
}

/** The state the founding seat signed, as the company's records hold it: the asset blinding every raise is composed with. */
const foundingState = signedFoundingState(
  company,
  { keyEpoch: 0, sealed: (await ledger.fetch(company, 0))!.sealedState },
  ada.signingSecret as Hex
);

let server: Server;
let base: string;
const tokens: Record<Who, string> = { ada: '', blake: '', cleo: '', vic: '', dora: '', gil: '' };

const call = async (method: string, path: string, opts: { token?: string; body?: unknown } = {}) => {
  const r = await fetch(base + path, {
    method,
    headers: { 'content-type': 'application/json', ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}) },
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body)
  });
  const body: unknown = await r.json().catch(() => null);
  return { status: r.status, body };
};

/* ── the page's side, as one device of one signed-in person ─────────────────── */

const apiAs = (who: Who) => async (path: string, init?: RequestInit) => {
  const r = await fetch(base + path, {
    ...init,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${tokens[who]}` }
  });
  const body = await r.json().catch(() => ({}));
  if (!r.ok)
    throw Object.assign(new Error(body?.error ?? `request failed: ${r.status}`), {
      nothingWasSent: body?.nothingWasSent
    });
  return body;
};
const sendAs = (who: Who) => async (path: string, init: { method: string; body?: string }) => {
  const r = await fetch(base + path, {
    method: init.method,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${tokens[who]}` },
    ...(init.body === undefined ? {} : { body: init.body })
  });
  return { status: r.status, body: await r.json().catch(() => ({})) };
};

/* A second company, two of two, where people are invited and admitted as payees. */
const joined = await accounts.create(
  'Joined',
  [
    { name: 'Ada', role: 'admin', userId: USERS.ada },
    { name: 'Blake', role: 'approver', userId: USERS.blake }
  ],
  2,
  undefined,
  drawCompanyLabel()
);
const adaInJoined = await (async () => {
  const { label, account } = await heldAs(joined.account.id, joined.scope);
  const w = walletOf(0x41, label, joined.secrets[0]!.signingSecret as Hex);
  const statement = entryOf(w, label, account);
  await store.at(joined.scope).write((ops) =>
    ops.fileDirectory({
      company: joined.account.id,
      version: 1,
      change: {
        kind: 'claim',
        entry: directoryEntryMade({
          company: joined.account.id,
          person: USERS.ada,
          committeeKey: w.committeeKey,
          signed: statement,
          opening: w.opening,
          signingSecret: w.signing.secret,
          viewingKey: joined.viewingKey as Hex
        })
      }
    })
  );
  holds(joined.account.id, w);
  /* Entered over the service as Ada's device enters: the page's own calls, made when a filing is made. */
  const entered = recordsEnteredFor(
    manifestServiceOf(serviceSource(apiAs('ada'), joined.account.id)),
    joined.account.id,
    w.signing.secret
  );
  /* Ada founded Joined, so her seat's role is the founding seat's: she may invite. */
  return {
    committeeKey: w.committeeKey,
    statement,
    opening: w.opening,
    signingSecret: w.signing.secret,
    label,
    account,
    wallet: w,
    entered,
    held: { role: null, retired: false, rights: { every: true as const } }
  };
})();

/* A vault's adoption raised for the second company, and another proposal of it, written down before the server reads the store. */
const WIRED_VAULT = 'ab'.repeat(32);
{
  const { adoptionRoundOf } = await import('vaults-core/midnight/vault-start.js');
  const round = adoptionRoundOf(pureCircuits, WIRED_VAULT as Hex);
  const proposal = (id: string, chainId: string, digest: string): SealedProposal => ({
    id,
    accountId: joined.account.id,
    status: 'open',
    createdAt: '2026-10-20T18:03:28.101Z',
    raisedAt: '2026-10-20T18:03:50.963Z',
    chainId,
    digest,
    approvalCount: 0,
    keyEpoch: 0,
    sealed: { iv: '', tag: '', body: '' }
  });
  const joinedCompany = store.at(joined.scope);
  await joinedCompany.write((ops) => ops.putProposal(proposal('prp_wiredAdoptn1', round.proposal, round.payload), 0));
  await joinedCompany.write((ops) =>
    ops.putProposal(proposal('prp_wiredOther01', '21'.repeat(32), '22'.repeat(32)), 0)
  );
}

handInWiring({
  name: 'simulated',
  commitments: MidnightCommitments,
  createLedger: () => ledger,
  directoryChain: async (accountId, seats) => {
    const h = holding.get(accountId);
    return h === undefined
      ? null
      : {
          seats: { committee: [...h.committee], threshold: 1, seats: seats.filter((x) => h.seats.has(x)) },
          approvals: 1,
          seatBar: 1,
          retiredOnChain: () => null
        };
  }
});

const { app } = await importTheServer();

beforeAll(async () => {
  server = await new Promise<Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const a = server.address();
  if (!a || typeof a === 'string') throw new Error('no port');
  base = `http://127.0.0.1:${a.port}`;
  for (const who of PEOPLE) {
    const signedIn = await signInWithAWallet(call, { slot: SLOTS[who], origin: ORIGIN, network: NETWORK });
    expect(signedIn.userId).toBe(USERS[who]);
    tokens[who] = signedIn.token;
  }
});
afterAll(async () => {
  await new Promise<void>((r) => server.close(() => r()));
});

/** The account's asset blinding each raise was composed with, in order, as the worker's record holds it. */
const blindingsProvedWith: string[] = [];
const COMPANY_WIDE = 'cc'.repeat(32);

/** The seat each proposal took on this file's chain, as the account's history shows it once the invitee took it. */
const seatTaken = new Map<string, string>();
/** Where each proposal stands on this file's chain, as each wallet reads it: never by what the service's record says. */
const theChainWatched = roundsOnATestChain(
  async () => (await ledger.status(company))?.openProposals ?? [],
  (chainId) => {
    const c = closedWith.get(chainId);
    return c === undefined ? [] : [c];
  }
);
/** Set by a case: the chain shows none of the rounds this file sends but these, whatever the service answers. */
let theChainShowsOnly: ReadonlySet<string> | null = null;
const theChain = async (ids: readonly string[]) => {
  const read = await theChainWatched(ids);
  if (theChainShowsOnly !== null)
    for (const id of Object.keys(read)) if (!theChainShowsOnly.has(id)) read[id] = { held: 'never', approvals: 0 };
  return read;
};
theTestChain.rounds = (_company, ids) => theChainWatched(ids);
/** Whether the test's chain holds the batch Ada's founding device anchored: set false, the company is not founded on chain yet. */
let foundedOnChain = true;
/** What one person's device reads to believe the company's records: its directory, and their wallet's read of the chain. */
const readsOf = (who: Who) => ({
  /*
   * The company's records over the service's own manifest route, after the batch Ada's founding device anchored
   * while her seat was the account's only one: her entry, her first roster and the first state.
   */
  anchored: foundedOnChain
    ? anchoredOver(apiAs(who), company, undefined, undefined, {
        seat: wallets.ada.seat,
        signingSecret: wallets.ada.signing.secret,
        records: [foundingRoster, foundingState],
        committee: [wallets.ada.committeeKey],
        directory: foundingEntry
      })
    : anchoredOver(apiAs(who), company),
  filings: async () => await serviceSource(apiAs(who), company).filings(),
  /* What this person's vault worker makes of each entry's opening, with the account's own compiled `signerLeaf`. */
  leaves: leavesOfTheContract,
  retiredOnChain: noRetirementOnChain,
  /* A seat invitation's proposal, as this person's vault worker makes it with the account's own functions. */
  proposalIdentity: async (change: SeatByAddressChange, salt: string) =>
    identityOfAChange({ accountPure: pureCircuits }, change, salt),
  /* The seat each signer invitation's proposal took, as this person's wallet reads the account's history. */
  invitedSeats: async (proposals: readonly string[]) =>
    Object.fromEntries(
      proposals.map((x) => [x.toLowerCase(), seatTaken.get(x.toLowerCase()) ?? invitedLeafOfTheTestChain(x)])
    ),
  holders: async (): Promise<AccountHoldersRead> => {
    const h = holding.get(company)!;
    /* The approvals the account asks for, as the person's own wallet reads them off this test's simulated chain. */
    const status = await ledger.status(company);
    if (status === null) throw new Error("the test's chain holds no account for the company");
    const bar = status.vaultThresholds.find((v) => v.vault === policyBarKey())?.threshold ?? null;
    return {
      committee: [...h.committee],
      threshold: 1,
      seats: [...h.seats],
      approvals: status.threshold,
      vaultThresholds: status.vaultThresholds.filter((v) => v.vault !== policyBarKey()),
      policyBar: bar,
      seatBar: seatBarOf(status.threshold, bar),
      adoptedVaults: [],
      account: ACCOUNT,
      founding: wallets.ada.seat,
      foundingCommittee: [wallets.ada.committeeKey]
    };
  }
});
const recordsOf = (who: Who) => ({
  directory: (asked?: RecordsAsked) =>
    directoryHere(
      {
        accountId: company,
        label: LABEL,
        viewingKey,
        ...readsOf(who),
        attested: async () =>
          Object.values(wallets).map((w) => ({
            committeeKey: w.committeeKey,
            statement: signRecordsKey(w.identity, LABEL, ACCOUNT, w.companyKey, w.seat)
          }))
      },
      asked
    ),
  state: async (id: string) => (id === '0' ? foundingState : null),
  people: async () => {
    throw new Error('no person is read in this test');
  },
  runs: async () => {
    throw new Error('no run is read in this test');
  },
  /* Where each proposal stands, as the person's own wallet reads this file's chain. */
  roundsOnChain: theChain,
  /* The account's own derivation of a proposal's identity, with which a proposal opened to be withdrawn is checked. */
  roundIdentity: pureCircuits
});

/** One person's device: its stand-in builder checks each value against what the device opened before it builds. */
const aDevice = (
  who: Who,
  signerId: string,
  o: { refuse?: string[]; adopted?: string[]; service?: (s: GovernedCallService) => GovernedCallService } = {}
): Doors => {
  const w = wallets[who as keyof typeof wallets];
  const read = recordsOf(who);
  /*
   * The anchor stand-in: once asked, this device reads every directory version filed as anchored, each under its own
   * digest in the batch that anchored the first, and until then reads them as the chain holds them, waiting.
   */
  let anchoredHere = false;
  const records = recordsHereServing({
    ...read,
    /* The company's proposals as the service keeps them sealed, from which this seat reads which addresses are invited. */
    proposals: async () => apiAs(who)(`/api/accounts/${company}/proposals`),
    /*
     * This seat's wallet reads its own approval marker too: each raise and approval the test's chain counted for it;
     * and, while the chain holds a proposal, whether this seat raised it.
     */
    roundsOnChain: async (ids: readonly string[]) =>
      Object.fromEntries(
        Object.entries(await read.roundsOnChain(ids)).map(([id, r]) => [
          id,
          {
            ...r,
            approvedHere: counted.has(`${id.toLowerCase()} ${signerId}`),
            ...(r.held === 'open' ? { raisedHere: raisedBy.has(`${id.toLowerCase()} ${signerId}`) } : {})
          }
        ])
      ),
    directory: async (asked?: RecordsAsked) => {
      const h = await read.directory(asked);
      if (!anchoredHere) return h;
      const held = new Map(h.records.directory);
      const digests = h.at(h.dir.version)?.digests ?? [];
      for (let v = 1; v <= h.dir.version; v += 1)
        if (!held.has(v)) held.set(v, { ...held.get(1)!, digest: digests[v - 1]! });
      return { ...h, records: { ...h.records, directory: held } };
    }
  });
  const service = {
    ...governedCallServiceThrough(viewOpenedEachTime(apiAs(who), company)),
    callState: async () => ({ account: 'ac'.repeat(32), blockHash: 'b', accountState: 'AS', parameters: 'PP' })
  };
  const roster = {
    view: viewOpenedEachTime(apiAs(who), company),
    accountId: company,
    viewingKey,
    signingSecret: w.signing.secret,
    label: LABEL,
    account: ACCOUNT,
    reads: readsOf(who),
    entered: recordsEnteredFor(manifestServiceOf(serviceSource(apiAs(who), company)), company, w.signing.secret)
  };
  return {
    service: o.service ? o.service(service) : service,
    builder: {
      governedCall: async ({ order, opened }) => {
        refuseWhatThisDeviceDidNotOpen({ accountPure: pureCircuits }, order, opened);
        refuseARaiseThatIsNotTheRecordedOne({ accountPure: pureCircuits }, order);
        const record = recordForOneCall(
          order,
          { signingSecret: '11'.repeat(32), blinding: '22'.repeat(32), scope: '33'.repeat(32) },
          opened
        );
        if (order.circuit === 'propose') blindingsProvedWith.push(Buffer.from(record.assetBlinding).toString('hex'));
        if (o.refuse?.includes(order.circuit)) throw new Error(`this device could not build ${order.circuit}`);
        /* The circuit refuses a second approval from one seat, and the device builds the call by running it. */
        if (order.circuit === 'approve' && counted.has(`${String(order.proposal).toLowerCase()} ${signerId}`)) {
          throw new CallNotBuilt('approve', 'you have already approved this proposal');
        }
        return { tx: Buffer.from(JSON.stringify({ signer: signerId, order })).toString('base64') };
      },
      proposalIdentity: async (change, salt) => identityOfAChange({ accountPure: pureCircuits }, change, salt)
    },
    material: { signingSecret: w.signing.secret, blinding: '22'.repeat(32), scope: '33'.repeat(32) },
    accountId: company,
    handOver: theDouble.sentByTheWalletOf(company),
    records,
    filing: {
      seat: w.seat,
      keyEpoch: 0,
      salt: () => newBlinding(),
      newId: () => newProposalId(),
      entered: roster.entered
    },
    approvers: async () => {
      const status = (await ledger.status(company))!;
      const { account } = await rosterHere(roster);
      return approverRosterFrom({
        threshold: status.threshold,
        vaultThresholds: status.vaultThresholds,
        seated: account.signers
          .filter((x) => x.status === 'active')
          .map((x) => ({ leaf: x.leafCommitment!, rights: EVERY_RIGHT })),
        adoptedVaults: o.adopted ?? [],
        companyWide: COMPANY_WIDE
      });
    },
    vaultName: (v) => (v === COMPANY_WIDE ? 'company-wide runs' : v),
    roster,
    sleep: async () => undefined,
    waitMs: 40,
    everyMs: 1,
    anchorDirectory: async () => {
      anchoredHere = true;
    }
  };
};

/** The address each person is invited at, and the invitation the inviting device raises with it: every right on every vault. */
const ADDRESS_SEEDS = { ada: 1, blake: 2, cleo: 3, vic: 4, dora: 5, gil: 6 } as const;
/** The account's own function making an address from a coin key and a salt. */
const INVITE_ADDRESS_OF = (c: Hex, salt: Hex) => MidnightCommitments.inviteAddressOf(c, salt);
/** The wallet of `who`, which signs the address it is invited at for the seat it asks for. */
const signsFor = (who: keyof typeof wallets) =>
  aJoinersWallet(committeeSigningKeyFor(wallets[who].identity, LABEL).value as Hex, ADDRESS_SEEDS[who]);
/** A person invited from Ada's device and accepting on their own, signed in as `as`, with what their device sealed. */
const invited = async (who: 'blake' | 'cleo' | 'dora' | 'vic', as: Who = who, person: string = USERS[as]) => {
  const opened = await call('GET', `/api/accounts/${company}`, { token: tokens.ada });
  const made = await inviteHere(
    {
      id: company,
      name: 'Seats',
      label: LABEL,
      account: ACCOUNT,
      keyEpoch: servedAccountOf(opened.body).keyEpoch,
      viewingKey
    },
    {
      committeeKey: wallets.ada.committeeKey,
      statement: entryOf(wallets.ada, LABEL, ACCOUNT),
      opening: wallets.ada.opening,
      signingSecret: wallets.ada.signing.secret,
      held: { role: 'admin', retired: false, rights: { every: true as const } },
      entered: recordsEnteredFor(
        manifestServiceOf(serviceSource(apiAs('ada'), company)),
        company,
        wallets.ada.signing.secret
      )
    },
    'signer',
    { name: who, role: ROLE_OF[who], person: USERS[who] },
    ORIGIN,
    writesOver(sendAs('ada'))
  );
  const sealedThere: PendingSeat[] = [];
  const accepted = await acceptAsSignerHere(
    await openInvitationHere(made.link, sendAs(as)),
    MidnightCommitments,
    {
      /* The keys this person's device makes: its filing key is the one their wallet's directory entry names. */
      newKeys: () => {
        const wrapping = newWrappingKeypair();
        return {
          signingSecret: wallets[who].signing.secret,
          signingPublicKey: wallets[who].signing.publicKey,
          wrappingSecret: wrapping.secret,
          wrappingPublicKey: wrapping.publicKey,
          blinding: wallets[who].blinding,
          salt: wallets[who].salt
        };
      },
      seal: async (seat) => {
        sealedThere.push(seat as PendingSeat);
      },
      promote: async () => undefined
    },
    sendAs(as),
    person,
    async () => wallets[who].committeeKey,
    signsFor(who).seatAddress
  );
  const seat = sealedThere[0]!;
  leaves.set(`${company} ${accepted.signerId}`, storedSignerLeaf(seat, MidnightCommitments));
  return { signerId: accepted.signerId!, fingerprint: accepted.fingerprint, seat };
};

/** A seated person gives their vault keys from their own device, folded into the roster from Ada's. */
const givesVaultKeys = async (who: 'blake' | 'cleo', signerId: string) => {
  const w = wallets[who];
  await offerVaultKeysHere(
    company,
    {
      signerId,
      signingSecret: w.signing.secret,
      companyKey: toHex(w.companyKey) as Hex,
      committeeKey: w.committeeKey,
      recordsKey: signRecordsKey(w.identity, LABEL, ACCOUNT, w.companyKey, w.seat),
      entry: entryOf(w, LABEL, ACCOUNT),
      viewingKey
    },
    viewOver(apiAs(who), company)
  );
  const folded = await foldOffersHere(aDevice('ada', ada.signerId).roster);
  expect(folded).toEqual({ folded: [w.seat], refused: [] });
};

/** The company as the server holds it now, opened here with the viewing key as a page opens it. */
const companyNow = async () => {
  const rec = servedAccountOf((await call('GET', `/api/accounts/${company}`, { token: tokens.ada })).body);
  return openAccount(rec, viewingKey, rec.roster);
};
const signersNow = async () => (await companyNow()).signers.map((s) => ({ name: s.name, status: s.status }));
const circuits = () => sent.map((x) => x.circuit);

const inviteOf = (who: Who) => {
  const a = anAddress(MidnightCommitments, ADDRESS_SEEDS[who]);
  return { address: a.address, salt: a.addressSalt, scope: wallets[who as keyof typeof wallets].opening.scope as Hex };
};
/**
 * The person takes the seat their approved invitation names, as the call their own wallet proves would: the
 * address they were invited at, and their seat's public key, blinding and rights.
 */
const takesTheSeat = async (who: Who, round: { chainId: string }) => {
  const w = wallets[who as keyof typeof wallets];
  seatTaken.set(round.chainId.toLowerCase(), w.seat.toLowerCase());
  await theInviteeTakesTheSeat(
    ledger,
    company,
    {
      ...anAddress(MidnightCommitments, ADDRESS_SEEDS[who]),
      signerPublicKey: MidnightCommitments.signerPublicKey(w.signing.secret),
      blinding: w.blinding,
      scope: w.opening.scope as Hex
    },
    round.chainId as Hex
  );
  closedWith.set(round.chainId.toLowerCase(), 'seatInvited');
};

describe("A COMPANY SEATS ITS SIGNERS FROM THEIR OWN DEVICES, ON THE PRODUCT'S ROUTES", () => {
  let blake: Awaited<ReturnType<typeof invited>>;

  it("THE SERVICE AS IT IS STARTED CHECKS A VAULT'S ADOPTION BY THE ACCOUNT'S OWN FUNCTIONS AND ASKS THE CHAIN WHICH VAULTS IT ADOPTED", async () => {
    const filer = signingPublicKeyOf(adaInJoined.signingSecret as Hex);
    const carried = (id: string) =>
      sendAs('ada')(`/api/accounts/${joined.account.id}/proposals/${id}/carried`, {
        method: 'POST',
        body: JSON.stringify({ vault: WIRED_VAULT, filer })
      });
    /*
     * RED WHEN: the service is started without the account's own functions for a vault's adoption, or without its read of
     * which vaults the account adopted - every resume would then leave its adoption open, and say only that it cannot check.
     */
    const adoption = await carried('prp_wiredAdoptn1');
    expect(adoption.body.error ?? '').not.toMatch(/cannot check which vaults/u);
    /* This test's chain answers no read of the vaults an account lists, so the adoption waits for it, and nothing else is said. */
    expect(adoption).toMatchObject({ status: 503, body: { nothingWasSent: true } });
    /* RED WHEN: the service started takes any proposal for the adoption of the vault named. */
    const other = await carried('prp_wiredOther01');
    expect(other.status).toBe(409);
    expect(other.body.error).toMatch(/not the adoption of that vault/u);
  });

  it("THE SIGN-IN ANSWER CARRIES EACH COMPANY'S NEWEST ROSTER, AS THE LIST OF COMPANIES DOES, SO A DEVICE CAN NAME IT", async () => {
    const me: unknown = await apiAs('ada')('/api/me');
    const listed: unknown = await apiAs('ada')('/api/accounts');
    if (!Array.isArray(listed)) throw new Error('the list of companies is not a list');
    const rosterIn = (rows: readonly unknown[]) =>
      bodyField(
        rows.find((a) => bodyField(a, 'id') === company),
        'roster'
      );
    const roster = rosterIn(bodyList(me, 'accounts'));
    /* RED WHEN: the companies a person signs in to come without their roster, so no device can open their names from them. */
    expect(bodyField(roster, 'version')).toBeGreaterThanOrEqual(1);
    expect(roster).toEqual(rosterIn(listed));
  });

  it('THE SERVICE CANNOT SEAT ANYBODY ITSELF: the routes that did are gone, and an admission the chain does not hold files nothing', async () => {
    blake = await invited('blake');
    /* RED WHEN: any route by which the service raised, approved or carried out a seat or a threshold with a key it held is served again. */
    for (const path of [
      'grant',
      `signers/${blake.signerId}/round`,
      `signers/${blake.signerId}/seat`,
      'threshold/round',
      'threshold',
      'vault-threshold',
      'vault-threshold/propose'
    ]) {
      const r = await call('POST', `/api/accounts/${company}/${path}`, {
        token: tokens.ada,
        body: { viewingKey, signerId: blake.signerId, newThreshold: 1 }
      });
      expect(r.status, path).toBe(404);
    }
    /* RED WHEN: a person is admitted to the roster, and the company's key wrapped to them, before the chain holds their seat. */
    await expect(
      admitSignerHere(aDevice('ada', ada.signerId).roster, { signerId: blake.signerId, readOut: blake.fingerprint })
    ).rejects.toThrow(/does not hold this seat yet/u);
    expect(await signersNow()).toEqual([
      { name: 'Ada', status: 'active' },
      { name: 'blake', status: 'pending' }
    ]);
    /* RED WHEN: a person waiting for their seat does not find the company among their own. */
    const waitingIn: unknown = await apiAs('blake')('/api/accounts');
    if (!Array.isArray(waitingIn)) throw new Error('the list of companies is not a list');
    expect(waitingIn.filter((a) => bodyField(a, 'id') === company)).toHaveLength(1);
    expect(refusedHere).toEqual([]);
  });

  it('A SEAT IS REFUSED ON THE DEVICE, BEFORE ANYTHING IS SENT, FOR A FINGERPRINT NOT READ OUT BY THE JOINER, AND FOR A REQUEST NOT SEALED FOR ITS SIGN-IN', async () => {
    sent.length = 0;
    const doors = aDevice('ada', ada.signerId);
    /* RED WHEN: a seat is raised for keys whose fingerprint the person seating them was not read out. */
    await expect(
      byLink.seatSignerOnDevice(doors, {
        companyKeys: viewingKey,
        signerId: blake.signerId,
        readOut: "not the joiner's",
        inviteAddressOf: INVITE_ADDRESS_OF,
        invite: inviteOf('blake')
      })
    ).rejects.toBeInstanceOf(FingerprintsDiffer);
    /* Vic accepts Dora's invitation, signed in as himself, with Dora's sign-in sealed into the request. */
    const borrowed = await invited('dora', 'vic', USERS.dora);
    /* RED WHEN: a request sealed for one sign-in makes another a member when it is seated. */
    await expect(
      byLink.seatSignerOnDevice(doors, {
        companyKeys: viewingKey,
        signerId: borrowed.signerId,
        readOut: borrowed.fingerprint,
        inviteAddressOf: INVITE_ADDRESS_OF,
        invite: inviteOf('dora')
      })
    ).rejects.toThrow(/not sealed for the sign-in it would make a member/u);
    expect(sent).toEqual([]);
  });

  it('NO SECOND SIGNER IS RAISED, APPROVED OR SEATED BEFORE THE RECORDS THE COMPANY WAS FOUNDED WITH ARE ANCHORED ON CHAIN', async () => {
    sent.length = 0;
    foundedOnChain = false;
    try {
      /* RED WHEN: a seat beside the founding signer's is raised while nothing of the company is anchored - its founding seat would then be one of two. */
      await expect(
        byLink.seatSignerOnDevice(aDevice('ada', ada.signerId), {
          companyKeys: viewingKey,
          signerId: blake.signerId,
          readOut: blake.fingerprint,
          inviteAddressOf: INVITE_ADDRESS_OF,
          invite: inviteOf('blake')
        })
      ).rejects.toThrow(
        /No signer is added before the records the company was founded with are anchored on chain \(the company's founding records are not anchored on chain yet/u
      );
    } finally {
      foundedOnChain = true;
    }
    expect(circuits()).toEqual([]);
    expect((await ledger.status(company))!.signerCount).toBe(1);
  });

  it("THE SECOND SIGNER, ONE BEYOND A THRESHOLD OF ONE, IS INVITED FROM THE FIRST SIGNER'S DEVICE, TAKES THE SEAT, AND IS ADMITTED", async () => {
    sent.length = 0;
    const out = await byLink.seatSignerOnDevice(aDevice('ada', ada.signerId), {
      companyKeys: viewingKey,
      signerId: blake.signerId,
      readOut: blake.fingerprint,
      inviteAddressOf: INVITE_ADDRESS_OF,
      invite: inviteOf('blake')
    });
    /* RED WHEN: the page cannot raise or approve an invitation, or carries out a seat itself - the invitee takes it. */
    expect(out.state).toBe('waiting-for-the-invitee');
    expect(circuits()).toEqual(['propose']);
    expect(refusedHere).toEqual([]);
    /* RED WHEN: a person is admitted before the chain holds the seat they take. */
    expect((await signersNow()).find((x) => x.name === 'blake')!.status).toBe('pending');
    await takesTheSeat('blake', out.round!);
    /* Once the chain holds the seat, the inviting device admits the person to the roster. */
    await admitSignerHere(aDevice('ada', ada.signerId).roster, {
      signerId: blake.signerId,
      readOut: blake.fingerprint
    });
    expect(circuits()).toEqual(['propose']);
    /* RED WHEN: the seat carried out is not admitted to the roster the devices file. */
    expect(await signersNow()).toEqual([
      { name: 'Ada', status: 'active' },
      { name: 'blake', status: 'active' },
      { name: 'dora', status: 'pending' }
    ]);
    expect((await ledger.status(company))!.signerCount).toBe(2);
    /* RED WHEN: the company's key is wrapped to anything but the key made on Blake's own device. */
    const rec = await call('GET', `/api/accounts/${company}`, { token: tokens.blake });
    expect(rec.status).toBe(200);
    /* RED WHEN: the roster version an admission files from a device is not entered in the company's records, as the bytes kept. */
    const rosters = (
      (await treeServiceOf(serviceSource(apiAs('ada'), company)).pending(company, EMPTY_ROOT)) ?? []
    ).filter((e) => bodyField(e, 'store') === 'company' && bodyField(e, 'kind') === 'roster');
    const held = servedAccountOf(rec.body);
    expect(held.roster).not.toBeNull();
    expect(rosters.at(-1)).toMatchObject(companyRecordEntry(held.roster!));
    expect(
      unwrapKey(
        held.wrappedKeys.find((k) => k.signerId === blake.signerId)!,
        blake.seat.wrappingSecret
      )
    ).toBe(viewingKey);
    /* The roster is a record the company's seats file, and no longer part of the account record. */
    expect(bodyField(rec.body, 'sealedRoster')).toBeUndefined();
    expect(held.roster?.kind).toBe('roster');
    /* RED WHEN: the proposal that seated Blake, who came by link, carries no invitation naming his leaf for his own entry to carry. */
    const { seatInvitationIn } = await import('vaults-core/core/proposal-filing.js');
    const listed = servedProposalsOf(
      (await call('GET', `/api/accounts/${company}/proposals`, { token: tokens.ada })).body
    );
    const carried = seatInvitationIn(listed, company, viewingKey, wallets.blake.seat);
    expect(carried?.terms).toMatchObject({
      company,
      person: USERS.blake,
      name: 'blake',
      role: 'admin',
      leaf: wallets.blake.seat.toLowerCase()
    });
    expect(carried?.signedBy).toBe(signingPublicKeyOf(wallets.ada.signing.secret));
    /* Blake's wallet joins the company's committee, and he gives his vault keys from his own device. */
    holds(company, wallets.blake);
    await givesVaultKeys('blake', blake.signerId);
  });

  it("ONE VAULT'S APPROVALS ARE CHANGED FROM A DEVICE, AND A CHANGE THAT WOULD LEAVE A VAULT UNABLE TO PAY IS REFUSED THERE", async () => {
    sent.length = 0;
    const VAULT = 'a1'.repeat(32);
    const adaDevice = aDevice('ada', ada.signerId);
    /*
     * Ada's device first wrote down another vault's first secret run, still open: a proposal no page approves from the
     * company's proposals, which her device must pass over when it looks for a change of its own.
     */
    const { sealVaultSecretProposal, signProposalFiling } = await import('vaults-core/core/proposal-filing.js');
    const starting = 'a5'.repeat(32) as Hex;
    const [digest, salt] = ['a6'.repeat(32) as Hex, 'a7'.repeat(32) as Hex];
    const firstSecret = signProposalFiling(
      company,
      {
        id: newProposalId(),
        digest,
        chainId: MidnightCommitments.proposalId(digest, salt, starting),
        keyEpoch: 0,
        createdAt: new Date().toISOString(),
        sealed: sealVaultSecretProposal({
          accountId: company,
          viewingKey,
          summary: 'Finish setting up a new vault',
          proposedBy: ada.signerId,
          run: { vault: starting, root: 'a8'.repeat(32) as Hex, payees: '1', opensAt: '1', closesAt: '2' },
          change: { asset: NO_ASSET, amount: 0n, batchDigest: '00'.repeat(32) as Hex, salt }
        })
      },
      wallets.ada.signing.secret as Hex
    );
    const written = await call('POST', `/api/accounts/${company}/proposals`, {
      token: tokens.ada,
      body: { proposal: firstSecret, salt, vault: starting, entries: adasEntry(company, firstSecret) }
    });
    expect(written.status, JSON.stringify(written.body)).toBe(200);
    /*
     * RED WHEN: a vault's own threshold cannot be changed from a device - or an open record of a kind this page does
     * not act on, written down by this very seat, stops it raising one.
     */
    expect(
      (await device.changeVaultThresholdOnDevice(adaDevice, { viewingKey, vault: VAULT, newThreshold: 2, seated: 2 }))
        .state
    ).toBe('done');
    expect(circuits()).toEqual(['propose', 'setVaultThreshold']);
    expect((await ledger.status(company))!.vaultThresholds).toEqual([{ vault: VAULT, threshold: 2 }]);
    sent.length = 0;
    /* RED WHEN: a threshold no two signers can meet is raised: company-wide runs could then never be paid. */
    await expect(
      device.changeThresholdOnDevice(aDevice('ada', ada.signerId, { adopted: [VAULT] }), {
        viewingKey,
        newThreshold: 3,
        seated: 2
      })
    ).rejects.toThrow(
      /would leave a vault unable to pay: company-wide runs \(its runs need 3 approvals and 2 signers could give them\)\. /u
    );
    expect(sent).toEqual([]);
  });

  it('THE THRESHOLD IS RAISED TO TWO FROM A DEVICE, AND THE THIRD SIGNER, BEYOND IT, IS FINISHED FROM A SECOND DEVICE', async () => {
    sent.length = 0;
    const adaDevice = aDevice('ada', ada.signerId);
    /* RED WHEN: the threshold cannot be changed from a device - the company can then never require more than one approval. */
    expect((await device.changeThresholdOnDevice(adaDevice, { viewingKey, newThreshold: 2, seated: 2 })).state).toBe(
      'done'
    );
    expect((await ledger.status(company))!.threshold).toBe(2);

    const cleo = await invited('cleo');
    sent.length = 0;
    const first = await byLink.seatSignerOnDevice(adaDevice, {
      companyKeys: viewingKey,
      signerId: cleo.signerId,
      readOut: cleo.fingerprint,
      inviteAddressOf: INVITE_ADDRESS_OF,
      invite: inviteOf('cleo')
    });
    /* One approval of two: nothing is carried out, and the page is told the proposal waits for the others. */
    expect(first.state).toBe('waiting-for-approvals');
    expect(circuits()).toEqual(['propose']);
    expect((await signersNow()).find((s) => s.name === 'cleo')!.status).toBe('pending');

    /* One approval of two: the seat is refused to the invitee until the second is given. */
    await expect(takesTheSeat('cleo', first.round!)).rejects.toThrow(/not enough approvals/u);

    /* RED WHEN: the second signer's device cannot approve an invitation or admit the person who took it - a company larger than its threshold is never finished. */
    const second = await byLink.seatSignerOnDevice(aDevice('blake', blake.signerId), {
      companyKeys: viewingKey,
      signerId: cleo.signerId,
      readOut: cleo.fingerprint,
      inviteAddressOf: INVITE_ADDRESS_OF,
      invite: inviteOf('cleo')
    });
    expect(second.state).toBe('waiting-for-the-invitee');
    await takesTheSeat('cleo', second.round!);
    await admitSignerHere(aDevice('blake', blake.signerId).roster, {
      signerId: cleo.signerId,
      readOut: cleo.fingerprint
    });
    expect(sent.map((s) => `${s.circuit} ${s.signer === blake.signerId ? 'blake' : 'ada'}`)).toEqual([
      'propose ada',
      'approve blake'
    ]);
    expect((await signersNow()).filter((x) => x.name !== 'dora').map((s) => s.status)).toEqual([
      'active',
      'active',
      'active'
    ]);
    expect((await ledger.status(company))!.signerCount).toBe(3);
    expect(refusedHere).toEqual([]);
    /* The chain holds Cleo's seat, and her wallet joins the committee. */
    holds(company, wallets.cleo);
  }, 45_000);

  it('A SIGNER SEATED AFTER THE COMPANY WAS CREATED RAISES A CHANGE FROM THEIR OWN DEVICE, A RECORD THE SERVICE ALTERED IS NOT APPROVED, AND THE COMPANY FINISHES IT', async () => {
    sent.length = 0;
    blindingsProvedWith.length = 0;
    /* RED WHEN: a signer seated after the deploy cannot raise or approve - their seat then acts on nothing. */
    expect(
      (
        await device.changeThresholdOnDevice(aDevice('blake', blake.signerId), {
          viewingKey,
          newThreshold: 3,
          seated: 3
        })
      ).state
    ).toBe('waiting-for-approvals');
    expect(sent.map((s) => `${s.circuit} ${s.signer === blake.signerId ? 'blake' : 'other'}`)).toEqual([
      'propose blake'
    ]);
    /* RED WHEN: the raise is composed with anything but the asset blinding in the state the founding seat signed. */
    const kept = await ledger.fetch(company, 0);
    expect(blindingsProvedWith).toEqual([
      openStateRecord({ sealed: kept!.sealedState }, viewingKey).blinding.assetBlinding
    ]);

    sent.length = 0;
    /* The service hands Ada's device Blake's proposal under another identity than the one he signed. */
    const altered = aDevice('ada', ada.signerId, {
      service: (s) => ({
        ...s,
        sealedProposals: async (id: string) => {
          if (s.sealedProposals === undefined) throw new Error('this service lists no proposals');
          return (await s.sealedProposals(id)).map((p) =>
            p.status === 'open' ? { ...p, chainId: 'ee'.repeat(32) } : p
          );
        }
      })
    });
    /* RED WHEN: a device approves a proposal served under its id as other bytes than the company's records name - refused at the list, before it is read. */
    await expect(device.changeThresholdOnDevice(altered, { viewingKey, newThreshold: 3, seated: 3 })).rejects.toThrow(
      /the service gave it as other bytes than the company's records name/u
    );
    expect(sent).toEqual([]);

    /* RED WHEN: an honest company cannot finish a change a late signer raised. */
    expect(
      (await device.changeThresholdOnDevice(aDevice('ada', ada.signerId), { viewingKey, newThreshold: 3, seated: 3 }))
        .state
    ).toBe('done');
    expect(circuits()).toEqual(['approve', 'setThreshold']);
    expect((await ledger.status(company))!.threshold).toBe(3);
    expect(refusedHere).toEqual([]);
  });

  it('A PROPOSAL RAISED FROM A DEVICE IS WITHDRAWN FROM IT, BY THE CALL IT PROVES', async () => {
    sent.length = 0;
    const adaDevice = aDevice('ada', ada.signerId);
    const raised = await device.changeThresholdOnDevice(adaDevice, { viewingKey, newThreshold: 2, seated: 3 });
    expect(raised.state).toBe('waiting-for-approvals');
    const round = raised.round!;
    /* Read while the chain holds it, as a device watching the chain has: this file's chain then knows the block that raised it. */
    expect((await standingOnChainHere(recordsOf('ada'), [round]))[0]!.status).toBe('open');
    /* RED WHEN: a proposal the chain holds cannot be withdrawn from the device that raised it, or is withdrawn with no call. */
    expect((await device.withdrawOnDevice(adaDevice, { round, viewingKey })).status).toBe('cancelled');
    expect(circuits()).toEqual(['propose', 'cancel']);
    /* The service's record of it says carried out: where it stands is read from the chain, which took the withdrawal. */
    const kept = (await theCompany.read((r) => r.getProposal(round.id)))!;
    const executed = await theCompany.write((ops) => ops.putProposal({ ...kept, status: 'executed' }, versionOf(kept)));
    /* RED WHEN: a device reads where a proposal stands from the service's record, or this file's chain names a close the chain did not take. */
    expect(
      (await standingOnChainHere(recordsOf('ada'), [(await theCompany.read((r) => r.getProposal(round.id)))!]))[0]!
        .status
    ).toBe('cancelled');
    await theCompany.write((ops) => ops.putProposal(kept, executed));
    expect((await ledger.status(company))!.openProposals.map((p) => p.id)).not.toContain(round.chainId);
    expect(refusedHere).toEqual([]);
  });

  it('A CHANGE THE SERVICE SAYS THE CHAIN HOLDS, AND THE CHAIN DOES NOT SHOW, IS SENT AND NOT YET SEEN, FIRST AND WHEN SENT AGAIN', async () => {
    sent.length = 0;
    const adaDevice = aDevice('ada', ada.signerId);
    /* The chain shows every round raised before this case, and none this case sends. */
    theChainShowsOnly = new Set((await theCompany.read((r) => r.listProposals())).map((p) => p.chainId.toLowerCase()));
    try {
      /* RED WHEN: a change's raise is taken as seen on the chain because the service's answer to its filing says so. */
      await expect(
        device.changeThresholdOnDevice(adaDevice, { viewingKey, newThreshold: 2, seated: 3 })
      ).rejects.toBeInstanceOf(device.SentAndNotYetSeen);
      expect(circuits()).toEqual(['propose']);
      /* Another change, whose first send reaches no chain: it is written down and not sent. */
      theDoor.raisesLandNowhere = true;
      await expect(
        device.changeThresholdOnDevice(adaDevice, { viewingKey, newThreshold: 1, seated: 3 })
      ).rejects.toBeInstanceOf(device.SentAndNotYetSeen);
      theDoor.raisesLandNowhere = false;
      /* RED WHEN: a change sent again is taken as seen on the chain because the service's answer to the send says so, or cannot be sent again at all. */
      await expect(
        device.changeThresholdOnDevice(adaDevice, { viewingKey, newThreshold: 1, seated: 3 })
      ).rejects.toBeInstanceOf(device.SentAndNotYetSeen);
    } finally {
      theChainShowsOnly = null;
      theDoor.raisesLandNowhere = false;
    }
    expect(circuits()).toEqual(['propose', 'propose', 'propose']);
  });
  it('SOMEBODY WHO IS NOT A MEMBER IS NOT ANSWERED ON ANY ROUTE A DEVICE SEATS OR RELAYS THROUGH, AND A PERSON NOT WAITING IS NOT ADMITTED', async () => {
    const tx = Buffer.from('{}').toString('base64');
    const proposal = servedProposalsOf(
      (await call('GET', `/api/accounts/${company}/proposals`, { token: tokens.ada })).body
    )[0]?.id;
    for (const [method, path] of [
      ['POST', `/api/accounts/${company}/signers/${blake.signerId}/admit`],
      ['POST', `/api/accounts/${company}/roster`],
      ['PUT', `/api/accounts/${company}/vault-keys`],
      ['GET', `/api/accounts/${company}/vault-keys/offers`],
      ['POST', `/api/accounts/${company}/proposals`],
      ['POST', `/api/accounts/${company}/proposals/${proposal}/standing`],
      ['POST', `/api/accounts/${company}/proposals/${proposal}/cancel`],
      ['POST', `/api/accounts/${company}/proposals/${proposal}/closed`]
    ] as const) {
      /* RED WHEN: a route a seat's device uses answers somebody who is not a member of the company. */
      expect(
        (await call(method, path, { token: tokens.vic, ...(method === 'GET' ? {} : { body: { tx } }) })).status,
        path
      ).toBe(404);
    }
    /* RED WHEN: a signer already seated is admitted again. */
    const again = await call('POST', `/api/accounts/${company}/signers/${blake.signerId}/admit`, {
      token: tokens.ada,
      body: {
        roster: { version: 9, message: {} },
        leaf: 'ab'.repeat(32),
        wrap: { ephemeral: 'ab'.repeat(32), iv: '', tag: '', body: '' },
        index: { accountId: company, signerCount: 3, readers: [], filers: [] }
      }
    });
    expect(again.status).toBe(409);
    expect(bodyField(again.body, 'refused')).toBe('not-waiting');
  });
  it("A PERSON'S STATUS AND ADMISSION ANSWER ONLY A MEMBER OF THEIR COMPANY, BEHIND THE SERVICE'S OWN GATE", async () => {
    const at = joined.account.id;
    const opened = await call('GET', `/api/accounts/${at}`, { token: tokens.ada });
    const made = await inviteHere(
      {
        id: at,
        name: 'Joined',
        label: adaInJoined.label,
        account: adaInJoined.account,
        keyEpoch: servedAccountOf(opened.body).keyEpoch,
        viewingKey: joined.viewingKey
      },
      adaInJoined,
      'employee',
      {
        name: 'Eli',
        email: 'eli@joined.co',
        title: 'Engineer',
        asset: NO_ASSET,
        baseAmount: 1n,
        classification: 'full-time' as const,
        startDate: '2026-10-01'
      },
      ORIGIN,
      writesOver(sendAs('ada'))
    );
    const person = made.person!;
    for (const [path, member] of [
      [`/api/accounts/${at}/people/${person}/status`, 'not-this-change'],
      [`/api/accounts/${at}/employees/${person}/admit`, 'nothing-handed-over']
    ] as const) {
      /* RED WHEN: somebody who is not a member of the person's company reaches the route at all. */
      expect((await call('POST', path, { token: tokens.vic, body: {} })).status, path).toBe(404);
      /* RED WHEN: a member of the person's company is turned away at the gate rather than answered by the route. */
      expect((await call('POST', path, { token: tokens.ada, body: {} })).body, path).toMatchObject({ refused: member });
    }
  });

  it("A PAYEE INVITED, ACCEPTED AND ADMITTED FROM DEVICES, AGAINST THE SERVICE'S OWN ROUTES", async () => {
    const { acceptAsPayeeHere } = await import('vaults-web-shared/invitation-taken-on-device.js');
    const { admitHere, readPeopleHere } = await import('vaults-web-shared/people-on-device.js');
    const { signJoinCode } = await import('midnight-identity/profile/join-code');
    const { payeeFor } = await import('vaults-core/testing/payees.js');
    const { TEST_NETWORK_COLOUR } = await import('../testing/a-test-network.js');
    const at = joined.account.id;
    const opened = await call('GET', `/api/accounts/${at}`, { token: tokens.ada });
    const joinedHere = {
      id: at,
      name: 'Joined',
      label: adaInJoined.label,
      account: adaInJoined.account,
      keyEpoch: servedAccountOf(opened.body).keyEpoch,
      viewingKey: joined.viewingKey
    };
    const made = await inviteHere(
      joinedHere,
      adaInJoined,
      'employee',
      {
        name: 'Fen',
        email: 'fen@joined.co',
        title: 'Engineer',
        asset: TEST_NETWORK_COLOUR,
        baseAmount: 1n,
        classification: 'full-time' as const,
        startDate: '2026-10-01'
      },
      ORIGIN,
      writesOver(sendAs('ada'))
    );
    /* Fen's own wallet signs the code for where Fen is paid, and Fen's device accepts the link with it. */
    const address = payeeFor('7e'.repeat(32), NETWORK).bech32;
    const code = signJoinCode(identityFromSecret(new Uint8Array(32).fill(77)), adaInJoined.label, USERS.vic, {
      kind: 'payee',
      address,
      payslipKey: 'cd'.repeat(32)
    });
    const accepted = await acceptAsPayeeHere(await openInvitationHere(made.link, sendAs('vic')), code, sendAs('vic'));
    /* RED WHEN: the service's invitation list hands a member the acceptance's hash, the sealed offer or what the payee handed over. */
    const listed: unknown = (await call('GET', `/api/accounts/${at}/invites`, { token: tokens.ada })).body;
    if (!Array.isArray(listed)) throw new Error('the invitations are not a list');
    const mine: unknown = listed.find((i) => bodyField(i, 'subjectId') === made.person);
    if (typeof mine !== 'object' || mine === null) throw new Error('the invitation is not listed');
    for (const field of ['acceptanceHash', 'offer', 'handover', 'token'])
      expect(Object.keys(mine), field).not.toContain(field);
    /* Ada's device: the directory as she believes it, her wallet's read of the chain, and her wallet's statement of her records key. */
    const seatOfAda = adaInJoined.statement.seat;
    const adasDevice = {
      company: joinedHere,
      signingSecret: adaInJoined.signingSecret,
      signedInAs: USERS.ada,
      view: listsOver(sendAs('ada'), joinedHere.id),
      writes: writesOver(sendAs('ada')),
      network: NETWORK,
      claimRefusal: signedClaimRefusal,
      entered: adaInJoined.entered,
      directory: (asked?: RecordsAsked) =>
        directoryHere(
          {
            accountId: at,
            label: adaInJoined.label,
            viewingKey: joined.viewingKey as Hex,
            filings: async () => await serviceSource(apiAs('ada'), at).filings(),
            holders: async () => ({
              committee: [adaInJoined.committeeKey],
              threshold: 1,
              seats: [seatOfAda],
              approvals: 1,
              vaultThresholds: [],
              policyBar: null,
              seatBar: 1,
              adoptedVaults: [],
              founding: seatOfAda,
              foundingCommittee: [adaInJoined.committeeKey],
              account: adaInJoined.account
            }),
            attested: async () => [
              {
                committeeKey: adaInJoined.committeeKey,
                statement: signRecordsKey(
                  adaInJoined.wallet.identity,
                  adaInJoined.label,
                  adaInJoined.account,
                  adaInJoined.wallet.companyKey,
                  seatOfAda
                )
              }
            ],
            anchored: anchoredOver(apiAs('ada'), at),
            leaves: leavesOfTheContract,
            retiredOnChain: noRetirementOnChain
          },
          asked
        )
    };
    const here = (await readPeopleHere(adasDevice)).people.find((p) => p.person.id === made.person)!;
    expect(here.handedOver).toBe(true);
    /* RED WHEN: the service's own hand-over route or invitation list gives the admitting device something it cannot admit from. */
    const admitted = await admitHere(adasDevice, here, accepted.fingerprint);
    expect(admitted).toMatchObject({
      status: 'active',
      address: { bech32: address },
      wrappingPublicKey: 'cd'.repeat(32)
    });
    const after = (await readPeopleHere(adasDevice)).people.find((p) => p.person.id === made.person)!;
    expect([after.person.status, after.handedOver]).toEqual(['active', false]);
  });
  it(
    'A SIGNER ADDED FROM A CODE FILES THEIR OWN ENTRY WITH THE INVITATION THE PROPOSAL TO SEAT THEM CARRIED, AND EVERY DEVICE BELIEVES IT FOR THEM',
    { timeout: 90_000 },
    async () => {
      const { signJoinCode } = await import('midnight-identity/profile/join-code');
      const { fileTheOwedDirectoryEntry, WAITING_FOR_ITS_INVITATION } =
        await import('vaults-web-shared/directory-filed-here.js');
      const w = wallets.gil;
      /* Gil's device makes his seat's keys and his wallet signs them into a code, for his own sign-in. */
      const sealedThere: PendingSeat[] = [];
      const made = await makeSignerCodeHere(
        company,
        MidnightCommitments,
        {
          newKeys: () => {
            const wrapping = newWrappingKeypair();
            return {
              signingSecret: w.signing.secret,
              signingPublicKey: w.signing.publicKey,
              wrappingSecret: wrapping.secret,
              wrappingPublicKey: wrapping.publicKey,
              blinding: w.blinding,
              salt: w.salt
            };
          },
          seal: async (seat) => {
            sealedThere.push(seat as PendingSeat);
          }
        },
        async (parts) => signJoinCode(w.identity, LABEL, USERS.gil, parts),
        w.committeeKey,
        signsFor('gil').seatAddress
      );
      /* Ada pastes it: the invitation her seat signs names Gil and the leaf his code carries. */
      const opened = await call('GET', `/api/accounts/${company}`, { token: tokens.ada });
      const inviting = [
        {
          id: company,
          name: 'Seats',
          label: LABEL,
          account: ACCOUNT,
          keyEpoch: servedAccountOf(opened.body).keyEpoch,
          viewingKey
        },
        {
          committeeKey: wallets.ada.committeeKey,
          statement: entryOf(wallets.ada, LABEL, ACCOUNT),
          opening: wallets.ada.opening,
          signingSecret: wallets.ada.signing.secret,
          held: { role: 'admin', retired: false, rights: { every: true as const } },
          entered: recordsEnteredFor(
            manifestServiceOf(serviceSource(apiAs('ada'), company)),
            company,
            wallets.ada.signing.secret
          )
        }
      ] as const;
      /* RED WHEN: a seat made from a code for every vault is added as an approver, holding on the chain every right its role does not give. */
      await expect(
        addSignerFromCodeHere(
          ...inviting,
          made.code,
          { name: 'gil', role: 'approver' },
          codeAsksOver(sendAs('ada')),
          leavesOfTheContract,
          INVITE_ADDRESS_OF
        )
      ).rejects.toThrow(/can be added only as an admin, not as an approver\. Invite this person by their address/u);
      const added = await addSignerFromCodeHere(
        ...inviting,
        made.code,
        { name: 'gil', role: 'admin' },
        codeAsksOver(sendAs('ada')),
        leavesOfTheContract,
        INVITE_ADDRESS_OF
      );
      leaves.set(`${company} ${added.id}`, w.seat);
      /* Invited at the company's threshold of three: Ada raises and approves, Blake approves, Cleo approves, Gil takes the seat and Ada admits him. */
      /* Ada raises it carrying her own seat as an inviter record, for Gil's wallet, which kept no inviter from a code. */
      const adaAsInviter = {
        committeeKey: wallets.ada.committeeKey,
        statement: entryOf(wallets.ada, LABEL, ACCOUNT),
        opening: wallets.ada.opening
      };
      expect(
        (
          await byLink.seatSignerOnDevice(aDevice('ada', ada.signerId), {
            companyKeys: viewingKey,
            signerId: added.id,
            readOut: made.fingerprint,
            inviter: adaAsInviter,
            inviteAddressOf: INVITE_ADDRESS_OF,
            invite: inviteOf('gil')
          })
        ).state
      ).toBe('waiting-for-approvals');
      {
        const { seatInviterIn } = await import('vaults-core/core/proposal-filing.js');
        const { inviterForTheWallet } = await import('vaults-web-shared/invitation-taken-on-device.js');
        const listed = servedProposalsOf(
          (await call('GET', `/api/accounts/${company}/proposals`, { token: tokens.ada })).body
        );
        /* RED WHEN: the proposal adding a person from a code carries no seat for their wallet to keep the company's account on. */
        expect(seatInviterIn(listed, company, viewingKey, w.seat)).toEqual(adaAsInviter);
        /* Gil's device kept none, so his wallet is handed Ada's while the account holds her seat. */
        expect(
          inviterForTheWallet(undefined, seatInviterIn(listed, company, viewingKey, w.seat), [wallets.ada.seat])
        ).toEqual(adaAsInviter);
        /* RED WHEN: a kept inviter whose seat the account no longer holds is handed over in place of one it holds, so the wallet refuses. */
        const left = { ...adaAsInviter, statement: { ...adaAsInviter.statement, seat: 'ee'.repeat(32) } };
        expect(inviterForTheWallet(left, adaAsInviter, [wallets.ada.seat])).toEqual(adaAsInviter);
        expect(inviterForTheWallet(adaAsInviter, left, [wallets.ada.seat])).toEqual(adaAsInviter);
      }
      const seatedNow = (await companyNow()).signers;
      const idOf = (name: string) => seatedNow.find((x) => x.name === name)!.id;
      expect(
        (
          await byLink.seatSignerOnDevice(aDevice('blake', idOf('blake')), {
            companyKeys: viewingKey,
            signerId: added.id,
            readOut: made.fingerprint,
            inviteAddressOf: INVITE_ADDRESS_OF,
            invite: inviteOf('gil')
          })
        ).state
      ).toBe('waiting-for-approvals');
      const last = await byLink.seatSignerOnDevice(aDevice('cleo', idOf('cleo')), {
        companyKeys: viewingKey,
        signerId: added.id,
        readOut: made.fingerprint,
        inviteAddressOf: INVITE_ADDRESS_OF,
        invite: inviteOf('gil')
      });
      expect(last.state).toBe('waiting-for-the-invitee');
      await takesTheSeat('gil', last.round!);
      /* Cleo's own wallet has not yet given the records key her entry names, so every device would refuse a roster her seat files. */
      const before = servedAccountOf((await call('GET', `/api/accounts/${company}`, { token: tokens.ada })).body).roster
        ?.version;
      /* RED WHEN: a seat that may not file the roster admits a person, filing a version every device refuses for who filed it. */
      await expect(
        admitSignerHere(aDevice('cleo', idOf('cleo')).roster, { signerId: added.id, readOut: made.fingerprint })
      ).rejects.toThrow(/may not file the company's roster.*Nothing was filed/su);
      expect(
        servedAccountOf((await call('GET', `/api/accounts/${company}`, { token: tokens.ada })).body).roster?.version
      ).toBe(before);
      await admitSignerHere(aDevice('ada', ada.signerId).roster, { signerId: added.id, readOut: made.fingerprint });
      holds(company, w);
      /* Gil's device, once admitted, files the entry it owes, with the invitation it never held itself. */
      let owed: OwedDirectoryEntry | null = {
        person: USERS.gil,
        company: LABEL,
        signed: { committeeKey: w.committeeKey, entry: entryOf(w, LABEL, ACCOUNT) },
        opening: sealedThere[0]!.opening!
      };
      const gilsOwed = {
        read: () => owed,
        settle: async () => {
          owed = null;
        }
      };
      const gilsKeys = async () => ({ signingSecret: w.signing.secret, viewingKey });
      const adaFounded = async () => wallets.ada.seat;
      const filingsServed = async (): Promise<readonly DirectoryFiling[]> =>
        await serviceSource(apiAs('ada'), company).filings();
      const gilsClaims = async () =>
        (await filingsServed()).filter((f) => f.change.kind === 'claim' && f.change.entry.statement.seat === w.seat);
      /* The service will not list the company's proposals to Gil's device, once. */
      const listsNothing = async (path: string, init?: RequestInit) => {
        if (path.endsWith('/proposals')) throw Object.assign(new Error('forbidden'), { status: 403 });
        return apiAs('gil')(path, init);
      };
      const waiting = await fileTheOwedDirectoryEntry(
        company,
        gilsOwed,
        gilsKeys,
        adaFounded,
        viewOver(listsNothing, company)
      );
      /* RED WHEN: a seat's entry is filed without its invitation, so no device ever believes it, or the device says it was filed. */
      expect(waiting).toEqual({ waitingForItsInvitation: WAITING_FOR_ITS_INVITATION });
      /* RED WHEN: the waiting entry is said to be tried again on opening the company, which files nothing now. */
      expect(WAITING_FOR_ITS_INVITATION).toMatch(/tried again in your next action in your wallet/u);
      expect(await gilsClaims()).toEqual([]);
      /* RED WHEN: an entry not filed is let go, so it is never tried again. */
      expect(owed).not.toBeNull();
      /* An entry for Gil's seat already filed without its invitation, as an older page filed it: believed by nobody. */
      const { directoryEntryMade: madeHere } = await import('vaults-core/midnight/seat-directory.js');
      const filingsNow = (await filingsServed()).length;
      await viewOver(apiAs('gil'), company)
        .current()
        .write([
          {
            to: 'directory',
            filing: {
              company,
              version: filingsNow + 1,
              change: {
                kind: 'claim',
                entry: madeHere({
                  company,
                  person: USERS.gil,
                  committeeKey: w.committeeKey,
                  signed: entryOf(w, LABEL, ACCOUNT),
                  opening: sealedThere[0]!.opening!,
                  signingSecret: w.signing.secret,
                  viewingKey
                })
              }
            }
          }
        ]);
      expect((await recordsOf('ada').directory()).dir.seats.find((x) => x.seat === w.seat)).toBeUndefined();
      /* On the next way in the list is given: the entry is filed again, this time with its invitation. */
      const filed = await fileTheOwedDirectoryEntry(
        company,
        gilsOwed,
        gilsKeys,
        adaFounded,
        viewOver(apiAs('gil'), company)
      );
      /* RED WHEN: an entry already there without its invitation is taken as filed, so the seat stays believed by nobody. */
      expect(filed).toBe('filed');
      expect(await gilsClaims()).toHaveLength(2);
      const here = await recordsOf('ada').directory();
      expect(here.dir.seats.find((x) => x.seat === w.seat)?.person).toBe(USERS.gil);
    }
  );

  it('A RECORD A SEAT FILED THAT ITS OWN DEVICE CANNOT OPEN STOPS THAT DEVICE RAISING A CHANGE, AND IS NEVER PASSED OVER', async () => {
    sent.length = 0;
    const { sealGovernanceProposal, signProposalFiling } = await import('vaults-core/core/proposal-filing.js');
    /* Sealed under a key no device of this company holds: it opens as no kind at all, so nothing can say it is not this change. */
    const [digest, salt] = ['b6'.repeat(32) as Hex, 'b7'.repeat(32) as Hex];
    const unread = signProposalFiling(
      company,
      {
        id: newProposalId(),
        digest,
        chainId: MidnightCommitments.proposalId(digest, salt),
        keyEpoch: 0,
        createdAt: new Date().toISOString(),
        sealed: sealGovernanceProposal({
          accountId: company,
          viewingKey: '9e'.repeat(32) as Hex,
          kind: 'set-threshold',
          summary: 'Change the approvals',
          noVault: 'b8'.repeat(32) as Hex,
          body: { newThreshold: 2 },
          change: { asset: NO_ASSET, amount: 0n, batchDigest: '00'.repeat(32) as Hex, salt },
          proposedBy: ada.signerId
        })
      },
      wallets.ada.signing.secret as Hex
    );
    expect(
      (
        await call('POST', `/api/accounts/${company}/proposals`, {
          token: tokens.ada,
          body: { proposal: unread, salt, entries: adasEntry(company, unread) }
        })
      ).status
    ).toBe(200);
    /* RED WHEN: a record this seat filed that its device cannot open is passed over, and a change is raised beside it. */
    await expect(
      device.changeVaultThresholdOnDevice(aDevice('ada', ada.signerId), {
        viewingKey,
        vault: 'a1'.repeat(32),
        newThreshold: 1,
        seated: 3
      })
    ).rejects.toThrow(/cannot read the company's record of this proposal/u);
    expect(sent).toEqual([]);
  });
});
