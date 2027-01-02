import { identityFromSecret } from 'midnight-identity';
import { signJoinCode } from 'midnight-identity/profile/join-code';
import { SEED_ASSETS } from 'vaults-core/core/assets.js';
import { servedAccountOf } from 'vaults-core/core/company-records-served.js';
import { bigintJsonReplacer, type Hex, newSigningKeypair, signingPublicKeyOf } from 'vaults-core/core/crypto.js';
import { sealPerson } from 'vaults-core/core/person-record.js';
import type * as ProposalFiling from 'vaults-core/core/proposal-filing.js';
import { signRunFiling } from 'vaults-core/core/run-filing.js';
import { sealRecord } from 'vaults-core/core/sealed-records.js';
import type { RosterEmployee } from 'vaults-core/core/types.js';
import { signCompanyFiling, toCompanyWire } from 'vaults-core/midnight/sealed-record-wire.js';
import { companyLabelFrom } from 'vaults-core/testing/branded-ids.js';
import type * as TokenAmount from 'vaults-ui/format/token-amount';
import type * as AnchoredOnTheWayIn from 'vaults-web-shared/anchored-on-the-way-in.js';
import type * as CompanyCreation from 'vaults-web-shared/company-creation.js';
import type { OpenedAccount } from 'vaults-web-shared/company-judges.js';
import type * as Keyring from 'vaults-web-shared/keyring.js';
import type * as PeopleReadHere from 'vaults-web-shared/people-read-here.js';
import type * as RecordsAnchoredHere from 'vaults-web-shared/records-anchored-here.js';
import type * as RoundOpenedHere from 'vaults-web-shared/round-opened-here.js';
import type * as RunRebuiltHere from 'vaults-web-shared/run-rebuilt-here.js';
import type * as ServiceTransport from 'vaults-web-shared/service-transport.js';
import type * as VaultInfoHere from 'vaults-web-shared/vault-info-here.js';
import type * as VaultPageDoors from 'vaults-web-shared/vault-page-doors.js';
import type * as WalletAsks from 'vaults-web-shared/wallet-asks.js';
import { vi } from 'vitest';

import type * as FilingJudge from './filing-judge.js';

/* The stand-ins and sealed records the adapter's company tests read through: the keyring and the service are stood in
 * for, and records are sealed with the code a device seals them with. */
export const VK = '11'.repeat(32) as Hex;
export const OTHER_VK = '22'.repeat(32) as Hex;
export const NIGHT = SEED_ASSETS.find((a) => a.symbol === 'NIGHT')!;
/** The public leg of a run paying NIGHT, as the record keys it. */
export const NIGHT_PUBLICLY = `${NIGHT.code}:unshielded`;
export const PRIVATE_ADDRESS = 'mn_shield-addr_preview1qqqq';
export const PUBLIC_ADDRESS = 'mn_addr_preview1qqqq';
const isOpenedAccount = (v: unknown): v is OpenedAccount => typeof v === 'object' && v !== null && 'id' in v;
export const kr = {
  answers: {} as Record<string, unknown>,
  asked: [] as string[],
  keys: true,
  canOpen: true,
  user: 'u1',
  opened: 0,
  asking: 0,
  quiet: async () => ({ epoch: 0, newest: 0, key: VK, keyAt: () => VK, sealing: () => ({ key: VK, epoch: 0 }) }),
  /* The signing key of the seat this device holds, as the wallet read it for the tab. */
  ownKey: 'a1'.repeat(32),
  /* The company each opening of the saved keys named, as the company opened with them. */
  openedWith: [] as (string | undefined)[],
  account: {
    id: 'c1',
    name: 'Northwind',
    signers: [
      { id: 's1', name: 'Priya' },
      { id: 's2', name: 'Sam' }
    ]
  } as unknown,
  /* The indexer the person's own wallet names, and each vault the page's vault worker read there. */
  indexer: null as { indexerUri: string; indexerWsUri: string } | null,
  vaults: {} as Record<string, unknown>,
  readHere: [] as string[],
  /* The vaults the company's account has adopted, as the wallet reads the chain. */
  adopted: [] as string[],
  /* The vaults it retired and has not adopted again; undefined for a wallet that does not say. */
  retired: [] as string[] | undefined,
  /* The approvals the company's account asks for, as the wallet reads the chain; undefined when the wallet cannot say. */
  approvals: 2 as number | undefined,
  /* The name the person gave each company this device holds a creation of (kept or set aside), by company. */
  kept: {} as Record<string, string>,
  /* Each company this page entered and started the one-a-day anchor for, with the keys it was handed. */
  anchoring: [] as { company: string }[],
  /* The seats the account holds on the chain, its stored bar and its vaults' own thresholds, as the wallet reads them. */
  seats: [] as string[],
  policyBar: null as number | null,
  vaultThresholds: [] as { vault: string; threshold: number }[],
  /* The record ids this device's directory names, by kind, and the ones whose filer its judge refuses. */
  named: {} as Record<string, string[]>,
  unbelieved: [] as string[],
  leftOut: [] as string[],
  /* The records the list was checked against, by key, as the directory handed to that check named them. */
  listedFrom: [] as string[],
  /* What the vault builder was asked to check of an address claim, what it answers, and whether it can check one at all. */
  claims: [] as { claim: unknown; f: unknown }[],
  claimAnswer: null as string | null,
  claimCheck: true,
  /* The seats whose directory entry this device's directory read holds; null when that read gives no directory. */
  entries: null as string[] | null
};
/*
 * Where each proposal stands as the page's vault worker reads it off the chain (`roundsOnChain`), by its identity on the
 * chain, and each read it was asked for: the account, the indexer and the identities.
 */
export const chain = {
  rounds: {} as Record<string, unknown>,
  asked: [] as { account: string; indexer: unknown; chainIds: readonly string[]; seat?: unknown }[],
  /* Which payments the account records as paid, as the page's vault worker reads them off the chain (`paidLeaves`), by leaf; and each read it was asked for. */
  paid: {} as Record<string, boolean>,
  paidAsked: [] as { account: string; indexer: unknown; leaves: readonly string[] }[],
  paidFails: false,
  /* An answer the worker gives as it is, whatever leaves it was asked about; null to answer each leaf asked from `paid`. */
  paidAnswer: null as Record<string, boolean> | null
};
/* A one-off's record as the page's worker opens it: only its opening, which decodes the payee's address, is stood in for. */
export const oneOffs = { opened: {} as Record<string, Record<string, unknown>> };
vi.mock('./vault-builder.js', () => ({
  theVaultBuilder: async () => ({
    roundsOnChain: async (i: { account: string; indexer: unknown; chainIds: readonly string[] }) => {
      chain.asked.push(i);
      return Object.fromEntries(i.chainIds.map((id) => [id, chain.rounds[id] ?? { held: 'never', approvals: 0 }]));
    },
    paidLeaves: async (i: { account: string; indexer: unknown; leaves: readonly string[] }) => {
      chain.paidAsked.push(i);
      if (chain.paidFails) throw new Error('the indexer did not answer');
      if (chain.paidAnswer !== null) return chain.paidAnswer;
      return Object.fromEntries(i.leaves.map((l) => [l, chain.paid[l] ?? false]));
    },
    /* The stand-in chain, one vault or many asked at once: each named as read, the ask refused when any is not held. */
    vaultsOnChain: async (i: { vaults: readonly string[]; indexer: { indexerUri: string } }) =>
      i.vaults.map((vault) => {
        kr.readHere.push(`${vault} at ${i.indexer.indexerUri}`);
        if (kr.vaults[vault] === undefined) throw new Error('the indexer holds nothing for that vault');
        return kr.vaults[vault];
      }),
    ...(kr.claimCheck
      ? {
          addressClaimRefusal: async (claim: unknown, f: unknown) => {
            kr.claims.push({ claim, f });
            return kr.claimAnswer;
          }
        }
      : {}),
    /* A one-off's record, opened in the page's worker: it opens, under the company's key alone, to what `oneOffs.opened` holds for its id. */
    openOneOff: async (rec: { id: string }, key: string) => {
      if (key !== '11'.repeat(32) || !(rec.id in oneOffs.opened))
        throw new Error('this record does not open with that key');
      return oneOffs.opened[rec.id];
    }
  })
}));
/* Any anchor started on this page, recorded: entering a company starts none. */
vi.mock('vaults-web-shared/anchored-on-the-way-in.js', async (real) => ({
  ...(await real<typeof AnchoredOnTheWayIn>()),
  anchoredOnTheWayIn: (doors: { accountId: string }) => {
    kr.anchoring.push({ company: doors.accountId });
    return new Promise(() => undefined);
  }
}));
vi.mock('vaults-web-shared/records-anchored-here.js', async (real) => ({
  ...(await real<typeof RecordsAnchoredHere>()),
  anchorTheRecordsHere: (doors: { accountId: string }) => {
    kr.anchoring.push({ company: doors.accountId });
    return new Promise(() => undefined);
  }
}));
/* The seat the chain says each proposal took, as the person's own indexer gives it, and the proposals it was asked about. */
export const chainSeats = {
  took: {} as Record<string, string | null>,
  asked: [] as string[][],
  fails: false
};
/*
 * Stands in for opening the company on this device: it gives what `kr.account` holds, or throws it if it is an error,
 * and reports the signers' check to the console as the page's own read does.
 */
const openedAsKept = async (_view: unknown, sealed: { id: string }) =>
  (await import('vaults-web-shared/roster-here.js')).signersCheckNoted(async () => {
    if (kr.account instanceof Error) throw kr.account;
    return isOpenedAccount(kr.account) ? kr.account : null;
  }, sealed.id);
vi.mock('./filing-judge.js', async (real) => ({
  ...(await real<typeof FilingJudge>()),
  openedQuietly: openedAsKept,
  openedFromRow: (view: unknown, row: unknown) => openedAsKept(view, servedAccountOf(row)),
  rosterReadsIn: () => ({
    invitedSeats: async (proposals: string[]) => {
      chainSeats.asked.push(proposals);
      if (chainSeats.fails) throw new Error('the indexer did not answer');
      return chainSeats.took;
    }
  }),
  /* The company's keys as its directory gives them (`companyKeysFor`), stood in for by the one key of a company never changed. */
  filingJudgeFor: () => async () => Object.assign(() => null, {}),
  /* The directory this device believes, stood in for: the judge below reads `kr.named` and `kr.unbelieved` off it. */
  directoryHereFor: () => async () => ({
    records: {
      history: new Map(kr.named.proposal?.map((id) => [`proposal:proposal:${id}`, []]) ?? []),
      notYetAnchored: []
    },
    ...(kr.entries === null ? {} : { dir: { seats: kr.entries.map((seat) => ({ seat })) } })
  }),
  /* The asking judge counts its use (`kr.asking`): a page load uses only the quiet one. */
  companyKeysQuietlyFor: kr.quiet,
  companyKeysFor: async () => {
    kr.asking += 1;
    return kr.quiet();
  }
}));
/* What this device reads of the people: the real read, unless a test hands it an answer the real read never gives (a refused record named nowhere else). */
export const peopleAre = { answer: null as null | (() => unknown) };
vi.mock('vaults-web-shared/people-read-here.js', async (real) => {
  const actual = await real<typeof PeopleReadHere>();
  return {
    ...actual,
    readPeopleHere: (...a: Parameters<typeof actual.readPeopleHere>) =>
      peopleAre.answer === null ? actual.readPeopleHere(...a) : Promise.resolve(peopleAre.answer())
  };
});
/* The proposals that invite a signer by address, opened: what the core opens them to is the server's test, here only what the page asks and does with it. */
export const bya = {
  bodies: {} as Record<string, unknown>,
  asked: [] as { id: string; account: string; keys: unknown }[],
  throws: false
};
vi.mock('vaults-core/core/proposal-filing.js', async (real) => ({
  ...(await real<typeof ProposalFiling>()),
  addSignerByAddressIn: (rec: { id: string }, account: string, keys: unknown) => {
    bya.asked.push({ id: rec.id, account, keys });
    if (bya.throws) throw new Error('the core could not open it');
    return bya.bodies[rec.id] ?? null;
  }
}));
/* The name a vault was filed under, as this device reads it: what the read answers, and what it was asked with. */
export const info = {
  answer: { state: 'none' } as unknown,
  asked: [] as { vault: string; keys: unknown; account: string }[],
  fails: false
};
vi.mock('vaults-web-shared/vault-info-here.js', async (real) => ({
  ...(await real<typeof VaultInfoHere>()),
  vaultInfoRecordsRead: (account: string) => ({ account }),
  vaultInfoHere: async (doors: { companyKeys: unknown; records: { account: string } }, vault: string) => {
    info.asked.push({ vault, keys: doors.companyKeys, account: doors.records.account });
    if (info.fails) throw new Error('the records could not be read');
    return info.answer;
  }
}));
/** The ids of the rows of a list as the service serves one. */
const idsIn = vi.hoisted(() => (served: unknown): string[] => {
  const rows: readonly unknown[] = Array.isArray(served) ? served : [];
  return rows.flatMap((r) =>
    typeof r === 'object' && r !== null && 'id' in r && typeof r.id === 'string' ? [r.id] : []
  );
});
vi.mock('vaults-web-shared/vault-page-doors.js', async (real) => ({
  ...(await real<typeof VaultPageDoors>()),
  judgeIn: () =>
    Object.assign(
      (_filer: unknown, _kind: unknown, key: string) =>
        kr.unbelieved.some((id) => key.includes(id)) ? 'a seat this device does not believe filed it' : null,
      {}
    ),
  /* Unless a test says which runs the records name, they name every one the service gives. */
  namedHere: (_here: unknown, _store: string, kind: string) =>
    kr.named[kind] ?? (kind === 'run' ? idsIn(kr.answers['/api/accounts/c1/runs']) : []),
  /* The list as this device believes it, stood in for: the records named in `kr.leftOut` are left out as sealed under an older key. */
  listedHere: <T extends { id: string }>(
    here: { records?: { history?: Map<string, unknown> } },
    _store: string,
    listed: readonly T[]
  ) =>
    Object.assign(
      (() => {
        kr.listedFrom = [...(here.records?.history?.keys() ?? [])];
        return listed.filter((x) => !kr.leftOut.includes(x.id));
      })(),
      {
        leftOut: new Map(kr.leftOut.map((id) => [id, 'sealed under an older key'])),
        setAside: listed.filter((x) => kr.leftOut.includes(x.id))
      }
    )
}));
/*
 * The chain read and the filing check, as they are: taken through the module mocks so that, after each load's module
 * reset, they read the directory stand-in above, as every other import of it does.
 */
vi.mock('vaults-web-shared/run-rebuilt-here.js', async (real) => ({
  ...(await real<typeof RunRebuiltHere>())
}));
vi.mock('vaults-web-shared/round-opened-here.js', async (real) => ({
  ...(await real<typeof RoundOpenedHere>())
}));
vi.mock('vaults-web-shared/keyring.js', async (real) => ({
  ...(await real<typeof Keyring>()),
  currentUser: () => ({ id: kr.user }),
  forgetLocally: () => undefined,
  resumeSession: async () => null,
  /* This seat as the wallet read it for the tab: its public halves only. */
  seatHeldHere: () =>
    kr.keys
      ? { signerId: 's1', signingPublicKey: kr.ownKey, wrappingPublicKey: 'a2'.repeat(32), scope: 'a3'.repeat(32) }
      : null,
  canOpenCompanies: () => kr.canOpen,
  viewingKeyFor: () => VK,
  openKeysWithWallet: async (_o: unknown, _v: unknown, _a: unknown, company?: string) => {
    kr.opened += 1;
    kr.openedWith.push(company);
  }
}));
vi.mock('vaults-web-shared/wallet-asks.js', async (real) => ({
  ...(await real<typeof WalletAsks>()),
  /* Who holds the company, as the person's own wallet reads it with no press: the vaults its account has adopted, and its indexer. */
  /* `threshold` on this answer is the account's maintenance committee's, never the approvals the account asks for. */
  holdersFromTheWallet: async () => ({
    holders: {
      adoptedVaults: kr.adopted,
      ...(kr.retired === undefined ? {} : { retiredVaults: kr.retired }),
      threshold: 1,
      committee: [],
      seats: kr.seats,
      policyBar: kr.policyBar,
      vaultThresholds: kr.vaultThresholds,
      ...(kr.approvals === undefined
        ? {}
        : { approvals: kr.approvals, seatBar: Math.max(kr.approvals, kr.policyBar ?? 0) })
    },
    indexer: kr.indexer
  })
}));
vi.mock('vaults-web-shared/company-creation.js', async (real) => ({
  ...(await real<typeof CompanyCreation>()),
  companyNameKeptHere: (id: string) => kr.kept[id] ?? null,
  companiesBeingCreated: () => Object.keys(kr.kept)
}));
vi.mock('vaults-web-shared/service-transport.js', async (real) =>
  (await import('./service-in-memory.test-support.js')).withTheView({
    ...(await real<typeof ServiceTransport>()),
    api: async (path: string) => {
      kr.asked.push(path);
      const a = kr.answers[path];
      if (a instanceof Error) throw a;
      if (a === undefined) throw new Error(`the service has nothing at ${path}`);
      return JSON.parse(JSON.stringify(a, bigintJsonReplacer));
    }
  })
);

export const ROUTE = (r = '') => `/api/accounts/c1${r}`;
/* The seat that files the company's runs from its device. */
const RUNS_FILED_BY = newSigningKeypair().secret;
/* A run as a device seals and signs it: its payout sealed with its people, and what else `extra` gives signed beside the seal. */
export const sealedRun = (
  id: string,
  period: string,
  status: 'draft' | 'proposed' | 'settled',
  employees: unknown[],
  extra: Record<string, unknown> & {
    readonly payout?: Record<string, object>;
  } = {},
  key = VK,
  inside: Record<string, unknown> = {}
) => {
  const { payout, ...served } = extra;
  const retried = Object.values(payout ?? {}).flatMap((leg) =>
    ((leg as { retries?: { proposalId: string }[] }).retries ?? []).map((r) => r.proposalId)
  );
  return signRunFiling(
    'c1',
    {
      id,
      accountId: 'c1',
      period,
      status,
      payslips: [],
      keyEpoch: 1,
      proposalIds: ['p1', ...retried],
      sealed: sealRecord(
        'payroll',
        'c1',
        {
          employees,
          totals: {},
          proposalIds: { [NIGHT_PUBLICLY]: 'p1' },
          ...(payout === undefined ? {} : { payout }),
          ...inside
        },
        key
      ),
      ...served
    },
    RUNS_FILED_BY
  );
};
/** The company's label, as its record names it: every payee's code is signed for it. */
export const LABEL = `co_${'c1'.repeat(32)}`;
/** What makes a person payable: an address of `kind` their own wallet (numbered `n`) signed in a code, with their payslip key, kept in their record. */
export const REAL_ADDRESSES: Record<
  string,
  { readonly kind: string; readonly bech32: string; readonly [key: string]: string }
> = {
  '1 shielded': {
    kind: 'shielded',
    network: 'stagenet',
    coinPublicKey: '01'.repeat(32),
    encryptionPublicKey: '5b'.repeat(32),
    bech32:
      'mn_shield-addr_stagenet1qyqszqgpqyqszqgpqyqszqgpqyqszqgpqyqszqgpqyqszqgpqyq4kk6mtdd4kk6mtdd4kk6mtdd4kk6mtdd4kk6mtdd4kk6mtdd4kkcvfvr0u'
  },
  '2 unshielded': {
    kind: 'unshielded',
    network: 'stagenet',
    userAddress: '02'.repeat(32),
    bech32: 'mn_addr_stagenet1qgpqyqszqgpqyqszqgpqyqszqgpqyqszqgpqyqszqgpqyqszqgpq8fl0tq'
  }
};
export const payable = (n: number, kind: 'shielded' | 'unshielded', label = LABEL) => {
  const keys = n.toString(16).padStart(2, '0').repeat(32);
  /* Real addresses written out, since the address encoder in this page's window reads another window's bytes; any other n is not an address. */
  const address = REAL_ADDRESSES[`${n} ${kind}`] ?? {
    kind,
    bech32: `mn_${kind === 'shielded' ? 'shield-addr' : 'addr'}_test1${'q'.repeat(59)}${n}`
  };
  const payslipKey = keys;
  const payeeCode = signJoinCode(identityFromSecret(new Uint8Array(32).fill(n)), companyLabelFrom(label), `usr_${n}`, {
    kind: 'payee',
    address: address.bech32,
    payslipKey
  });
  return { address, wrappingPublicKey: payslipKey, handedOverBy: payeeCode.committeeKey.value, payeeCode };
};
/** A person as the people read answers: their newest record on the wire, and whether a hand-over waits. */
export const SEAT = newSigningKeypair().secret;
export const MADE = { madeBy: signingPublicKeyOf(SEAT), madeAt: '2026-09-01T00:00:00Z' };
const isRosterEmployee = (v: Record<string, unknown>): v is Record<string, unknown> & RosterEmployee =>
  typeof v['id'] === 'string' &&
  typeof v['accountId'] === 'string' &&
  typeof v['name'] === 'string' &&
  typeof v['status'] === 'string';
const personFiledFor = (given: Record<string, unknown>, company: string): RosterEmployee => {
  const person = { accountId: company, email: null, wrappingPublicKey: null, handedOverBy: null, ...MADE, ...given };
  if (!isRosterEmployee(person)) throw new Error('a person a test files carries an id, a name and a status');
  return person;
};
export const filedPerson = (given: Record<string, unknown>, handedOver?: boolean, key = VK, company = 'c1') => ({
  filed: toCompanyWire(signCompanyFiling(sealPerson(personFiledFor(given, company), 1, 1, key), SEAT)),
  ...(handedOver === undefined ? {} : { handedOver })
});
export const sealedProposal = (id: string, status: string, secrets: Record<string, unknown>) => ({
  id,
  accountId: 'c1',
  status,
  createdAt: '2026-09-20T10:00:00.000Z',
  digest: 'dd',
  chainId: 'cc',
  approvalCount: 99,
  keyEpoch: 1,
  sealed: sealRecord(
    'proposals',
    'c1',
    {
      kind: 'payroll',
      summary: 'Pay the October run, a sentence the service wrote',
      proposedBy: 's2',
      approvals: [{ signerId: 's1' }],
      vault: 'v',
      ...secrets
    },
    VK
  )
});

export function everything() {
  kr.answers[ROUTE()] = {
    id: 'c1',
    threshold: 2,
    signerCount: 2,
    wrappedKeys: [],
    companyLabel: LABEL,
    contractAddress: 'c0'.repeat(32)
  };
  kr.indexer = {
    indexerUri: 'https://indexer.wallet.example/api/v4/graphql',
    indexerWsUri: 'wss://indexer.wallet.example/api/v4/graphql/ws'
  };
  kr.vaults = {};
  kr.readHere = [];
  /* Both proposals carry the one identity on the chain; the chain holds it open at 1 of the 2 it was raised needing. */
  kr.named = { proposal: ['p1', 'p2'] };
  chain.rounds = { cc: { held: 'open', approvals: 1, needed: 2, raisedAt: Date.parse('2026-09-21T10:00:00.000Z') } };
  chain.asked = [];
  chain.paid = {};
  chain.paidAsked = [];
  chain.paidFails = false;
  chain.paidAnswer = null;
  kr.adopted = ['ab'.repeat(32), 'cd'.repeat(32)];
  kr.retired = [];
  kr.approvals = 2;
  kr.answers[ROUTE('/runs')] = [
    sealedRun(
      'run_0000000000r1',
      '2026-10',
      'draft',
      [
        { id: 'e1', name: 'Ana', asset: NIGHT.code, amount: 5_000_000n, paidTo: PRIVATE_ADDRESS },
        { id: 'e2', name: 'Bo', asset: NIGHT.code, amount: 2_000_000n, form: 'unshielded', paidTo: PUBLIC_ADDRESS },
        { id: 'e3', name: 'Cy', asset: NIGHT.code, amount: 1_000_000n, form: 'unshielded' },
        { id: 'e4', name: 'Di', asset: 'f0'.repeat(32), amount: 7n, paidTo: PRIVATE_ADDRESS },
        { id: 'e5', name: 'Ed', asset: NIGHT.code, amount: 500_000n, form: 'unshielded', paidTo: 'not an address' }
      ],
      { payout: { [NIGHT_PUBLICLY]: { vault: 'ab'.repeat(32), payees: 3n, leaves: ['01', '02', '03'] } } }
    ),
    sealedRun(
      'run_0000000000r0',
      '2026-09',
      'settled',
      [{ id: 'e1', name: 'Ana', asset: NIGHT.code, amount: 5n, paidTo: PRIVATE_ADDRESS }],
      { settledAt: '2026-09-30T12:00:00.000Z' }
    )
  ];
  kr.answers[ROUTE('/proposals')] = [
    sealedProposal('p1', 'open', { approvalRound: { state: 'short', approvals: 1, threshold: 2 } }),
    sealedProposal('p2', 'executed', { kind: 'add-signer', proposedBy: 'gone' })
  ];
  kr.answers[ROUTE('/people')] = {
    people: [
      filedPerson(
        {
          id: 'emp_e2',
          name: 'Bo',
          title: 'Designer',
          asset: NIGHT.code,
          baseAmount: 2_000_000n,
          startDate: '2026-02-01',
          status: 'active',
          ...payable(2, 'unshielded')
        },
        false
      ),
      filedPerson(
        {
          id: 'emp_e1',
          name: 'Ana',
          title: 'Engineer',
          asset: NIGHT.code,
          baseAmount: 5_000_000n,
          startDate: '2026-01-01',
          status: 'active',
          ...payable(1, 'shielded')
        },
        false
      ),
      filedPerson(
        {
          id: 'emp_e5',
          name: 'Eve',
          title: 'Writer',
          asset: NIGHT.code,
          baseAmount: 1n,
          startDate: '2026-03-01',
          status: 'pending',
          address: null
        },
        true
      ),
      filedPerson(
        {
          id: 'emp_e6',
          name: 'Fay',
          title: 'Writer',
          asset: NIGHT.code,
          baseAmount: 1n,
          startDate: '2026-03-01',
          status: 'pending',
          address: null
        },
        false
      ),
      filedPerson({
        id: 'emp_e7',
        name: 'Gus',
        title: 'Writer',
        asset: NIGHT.code,
        baseAmount: 1n,
        startDate: '2026-03-01',
        status: 'leaver',
        address: { kind: 'shielded' }
      })
    ]
  };
  kr.answers[ROUTE('/vaults')] = {
    rows: [
      { vault: 'ab'.repeat(32), recordedAt: '2026-09-01T00:00:00.000Z' },
      { vault: 'cd'.repeat(32), recordedAt: '2026-09-02T00:00:00.000Z' }
    ]
  };
  kr.answers[ROUTE('/invites')] = [
    { kind: 'signer', name: 'Tom', createdAt: '2026-09-10T00:00:00.000Z', expiresAt: '2999-01-01T00:00:00.000Z' },
    { kind: 'employee', createdAt: '2026-09-11T00:00:00.000Z' },
    { kind: 'employee', name: 'Used', createdAt: '2026-09-11T00:00:00.000Z', acceptedAt: '2026-09-12T00:00:00.000Z' },
    { kind: 'employee', name: 'Gone', createdAt: '2026-09-11T00:00:00.000Z', revokedAt: '2026-09-12T00:00:00.000Z' },
    { kind: 'employee', name: 'Old', createdAt: '2020-09-11T00:00:00.000Z', expiresAt: '2020-10-11T00:00:00.000Z' },
    { kind: 'vendor', name: 'Vik', createdAt: '2026-09-12T00:00:00.000Z' },
    { kind: 'vendor', name: 'Spent', createdAt: '2026-09-12T00:00:00.000Z', acceptedAt: '2026-09-13T00:00:00.000Z' },
    { kind: 'super-admin', name: 'Root', createdAt: '2026-09-12T00:00:00.000Z' }
  ];
}

/* The amount helpers of the same load as the adapter, since an amount is known only to the module that made it. */
export let visibilityOf: typeof TokenAmount.visibilityOf;
export let formatTokenAmount: typeof TokenAmount.formatTokenAmount;
let isAmount: (v: unknown) => boolean;
export async function load() {
  vi.resetModules();
  vi.stubEnv('VITE_WALLET_ORIGIN', 'http://wallet.localhost:5180');
  const amounts = await import('vaults-ui/format/token-amount');
  ({ visibilityOf, formatTokenAmount } = amounts);
  isAmount = (v) => v instanceof amounts.PublicAmount || v instanceof amounts.PrivateAmount;
  return { ...(await import('./company-records.js')), ...(await import('./company-vaults-read.js')) };
}

/** Every string in an answer, with where it is. */
export function strings(value: unknown, at = 'answer'): string[] {
  if (isAmount(value)) return [];
  if (typeof value === 'string') return [`${at}=${value}`];
  if (Array.isArray(value)) return value.flatMap((v, i) => strings(v, `${at}[${i}]`));
  if (value !== null && typeof value === 'object')
    return Object.entries(value).flatMap(([k, v]) => strings(v, `${at}.${k}`));
  return [];
}

/** Puts every stand-in back to its start before each test. */
export function putTheStandInsBack() {
  kr.asking = 0;
  info.answer = { state: 'none' };
  info.asked = [];
  info.fails = false;
  kr.anchoring = [];
  kr.seats = [];
  kr.policyBar = null;
  kr.vaultThresholds = [];
  kr.named = {};
  kr.unbelieved = [];
  kr.leftOut = [];
  kr.listedFrom = [];
  kr.claims = [];
  kr.claimAnswer = null;
  kr.claimCheck = true;
  kr.entries = null;
  kr.ownKey = 'a1'.repeat(32);
  kr.answers = {};
  kr.asked = [];
  kr.keys = true;
  kr.canOpen = true;
  kr.user = 'u1';
  kr.opened = 0;
  everything();
}

/** What a fixture slot holds, as an object to extend (an empty one when it holds none). */
export const heldAsRecord = (held: unknown): Record<string, unknown> =>
  typeof held === 'object' && held !== null ? Object.fromEntries(Object.entries(held)) : {};

/** The rows a fixture slot serves, whether it holds the list or an object carrying it as `rows`. */
export const rowsServed = (held: unknown): unknown[] => {
  const rows = Array.isArray(held) ? held : heldAsRecord(held)['rows'];
  return Array.isArray(rows) ? rows : [];
};
