// @vitest-environment jsdom
import { identityFromSecret } from 'midnight-identity';
import { committeeKeyFor } from 'midnight-identity/profile/committee-key';
import { companyLabelOf, readAccountAddress } from 'midnight-identity/profile/company-label';
import { signDirectoryEntry, signRecordsKey } from 'midnight-identity/profile/records-key';
import type { Asset, AssetRegistry } from 'vaults-core/core/assets.js';
import { type Hex, newSigningKeypair, newWrappingKeypair } from 'vaults-core/core/crypto.js';
import { recordsKeypairFrom } from 'vaults-core/midnight/company-nonce-secret.js';
import { fromWire, type WireVersion } from 'vaults-core/midnight/sealed-record-wire.js';
import { directoryEntryMade } from 'vaults-core/midnight/seat-directory.js';
import { SealedNotePool } from 'vaults-core/midnight/vault-pool.js';
import type * as CompanyJudges from 'vaults-web-shared/company-judges.js';
import { HttpSealedPoolStore } from 'vaults-web-shared/http-sealed-pool-store.js';
import type * as Keyring from 'vaults-web-shared/keyring.js';
import type * as ServiceTransport from 'vaults-web-shared/service-transport.js';
import { serviceAnswered } from 'vaults-web-shared/service-transport.js';
import { seatOpenedFor } from 'vaults-web-shared/testing/directory-seats.js';
import { readRoutesOverSend } from 'vaults-web-shared/testing/service-routes-in-memory.js';
import { manifestKept, storeReachOver } from 'vaults-web-shared/testing/writes-over-a-send.js';
import type * as WalletAsks from 'vaults-web-shared/wallet-asks.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import type * as FilingJudge from './filing-judge.js';
import { openViewOf } from './filing-judge.js';
import type { readVaultPrivateMoney as ReadVaultPrivateMoney } from './vault-private-money.js';

/* A vault's private money read through the adapter, with the product's own pool, store and reader; only the
 * keyring, the service and the page's vault worker are stood in for. */
/* A view of the company opened afresh for each read, as each opening of a page opens one. */
const aViewOf = (company: string) => openViewOf(company);
const VAULT = 'ab'.repeat(32);
const TOKEN = 'c1'.repeat(32);
const OTHER_TOKEN = 'c2'.repeat(32);
const SIGNING = newSigningKeypair();
const WRAPPING = newWrappingKeypair();
/* Priya's seat, made for her own wallet's committee key, and the opening her directory entry carries. */
const LABEL = companyLabelOf(new Uint8Array(32).fill(0xc1));
const ACCOUNT = readAccountAddress('c0'.repeat(32))!;
const PRIYA = identityFromSecret(new Uint8Array(32).fill(1));
const COMMITTEE_KEY = committeeKeyFor(PRIYA, LABEL);
const { seat: SEAT, opening: OPENING } = seatOpenedFor(COMMITTEE_KEY, 1);
const kr = vi.hoisted(() => ({
  /* The company's seat directory as the service serves it, and the seats the person's own wallet reads seated now. */
  filings: [] as unknown[],
  seated: [] as string[],
  committee: [] as unknown[],
  signedIn: 'u1' as string | null,
  keys: null as { readonly signingSecret: Hex } | null,
  roster: null as unknown,
  view: null as unknown,
  /* What the wallet's ask of who holds the company does instead of answering, when a test says so. */
  holdersFail: null as Error | null,
  filed: null as WireVersion | null,
  /* The signing secret of the seat that filed the pool, which entered it in the company's records. */
  filedBy: null as Hex | null,
  asked: [] as string[],
  /* The company key this tab's wallet released, and the seat this signer's own key material makes. */
  companyKey: null as string | null,
  released: 0,
  /* This seat's sealed copy of the vault's secret on the chain, and whether its wallet has released opened copies. */
  copyOnChain: null as string[] | null,
  copiesReleased: false,
  /* The vaults whose copy the chain fails to give at the next ask, once each. */
  copyFailsOnce: new Set<string>(),
  ownSeat: '',
  /* The indexer the person's own wallet names, and every read of the vault this device's worker made. */
  indexer: null as { indexerUri: string; indexerWsUri: string } | null,
  readHere: [] as string[],
  /* Whether the account adopted the vault, as the wallet reads it, and the notes the vault worker's rebuild names. */
  adopted: false,
  refusePut: false,
  rebuilt: null as { nonce: string; token: string; value: string; held: string; output: string }[] | null,
  /* How often the seat's public half, and the seat's own leaf from its secrets, were asked for. */
  shown: 0,
  /* How often the company's keys were read by the read that may open the wallet's window. */
  keysAsked: 0,
  ownSeatAsked: 0,
  /* The other vaults the account adopted, each vault's state on the chain where it differs, and each ask of the chain, one vault or many. */
  alsoAdopted: [] as string[],
  viewOf: {} as Record<string, unknown>,
  chainAsks: [] as string[],
  /* The vaults each read of vault records named, and whether a read naming more than one vault fails whole. */
  recordsAsked: [] as string[][],
  failJoined: false
}));
const theOneKey = () => ({
  epoch: 0,
  newest: 0,
  key: '5e'.repeat(32),
  keyAt: () => '5e'.repeat(32),
  sealing: () => ({ key: '5e'.repeat(32), epoch: 0 })
});
vi.mock('./filing-judge.js', async (real) => ({
  ...(await real<typeof FilingJudge>()),
  /* The company's keys as its directory gives them (`companyKeysFor`), stood in for by the one key of a company never changed. */
  companyKeysFor: async () => {
    kr.keysAsked += 1;
    return theOneKey();
  },
  companyKeysQuietlyFor: async () => theOneKey()
}));
vi.mock('vaults-web-shared/keyring.js', async (real) => ({
  ...(await real<typeof Keyring>()),
  currentUser: () => (kr.signedIn === null ? null : { id: kr.signedIn }),
  forgetLocally: () => undefined,
  resumeSession: async () => null,
  canOpenCompanies: () => true,
  pendingSeatsFor: () => [],
  /* The public half of the seat this tab holds keys for: all a read is given of the seat. */
  seatShownHere: async () => {
    kr.shown += 1;
    const { signingPublicKeyOf } = await import('vaults-core/core/crypto.js');
    return kr.keys === null ? null : { signingPublicKey: signingPublicKeyOf(kr.keys.signingSecret).toLowerCase() };
  },
  companyKeyReleasedFor: () => kr.companyKey,
  ownCopyReleasedFor: () => (kr.copiesReleased ? () => null : undefined),
  /* The wallet window that releases the company key: counted, and it releases the key when opened. */
  companyKeysForVaults: async () => {
    kr.released += 1;
    kr.companyKey = '11'.repeat(32);
    return { companyKey: kr.companyKey };
  },
  /* The company's viewing key, which opens every directory entry's proof here. */
  viewingKeyFor: () => '5e'.repeat(32)
}));
/* The company's roster as this device opens it, stood in for where the page's judges open it. */
vi.mock('vaults-web-shared/company-judges.js', async (real) => ({
  ...(await real<typeof CompanyJudges>()),
  openAccountWith: async () => kr.roster
}));
vi.mock('vaults-web-shared/wallet-asks.js', async (real) => ({
  ...(await real<typeof WalletAsks>()),
  holdersFromTheWallet: async (_origin: string, ask: { roles?: readonly string[] }) => {
    if (kr.holdersFail !== null) throw kr.holdersFail;
    return {
      holders: {
        committee: kr.committee,
        threshold: 1,
        seats: kr.seated,
        approvals: 1,
        adoptedVaults: kr.adopted ? [VAULT, ...kr.alsoAdopted] : [],
        vaultThresholds: [],
        policyBar: null,
        founding: SEAT,
        foundingCommittee: [{ tag: 'schnorr', value: '11'.repeat(32) }],
        account: ACCOUNT
      },
      vault: null,
      /* The account carried no removal: nothing is recorded under any roles key asked. */
      ...(ask.roles === undefined ? {} : { roles: ask.roles.map((key) => ({ key, value: null })) }),
      /* The indexer the wallet reads through: the vault is read there on this device, and nowhere else. */
      indexer: kr.indexer
    };
  }
}));
vi.mock('vaults-web-shared/service-transport.js', async (real) => {
  const api = async (path: string, init?: RequestInit) => {
    kr.asked.push(path);
    /* The newest version entered of each record named: the pool's once it is filed, and none of any other. */
    if (path === '/api/accounts/c1/manifest/newest') {
      const b = z
        .object({ records: z.array(z.object({ store: z.string(), kind: z.string(), id: z.string() })) })
        .parse(JSON.parse(String(init?.body)));
      const filed = kr.filed?.version ?? 0;
      return {
        versions: b.records.map((r) => (r.store === 'vault' && r.kind === 'pool' && r.id === VAULT ? filed : 0))
      };
    }
    /* The vault records read by name, each as its own read answers it. */
    if (path === '/api/accounts/c1/vault-records/read') {
      const b = z
        .object({ records: z.array(z.object({ vault: z.string(), record: z.string() })) })
        .parse(JSON.parse(String(init?.body)));
      const vaults = [...new Set(b.records.map((r) => r.vault))];
      kr.recordsAsked.push(vaults);
      if (kr.failJoined && vaults.length > 1) throw new Error('a read of many vaults failed');
      return {
        records: b.records.map((r) => ({
          record: r.record,
          filed: r.record === 'pool' && r.vault === VAULT ? kr.filed : null
        }))
      };
    }
    if (path === '/api/accounts/c1/records/read') {
      const b = z
        .object({ records: z.array(z.object({ kind: z.string(), id: z.string(), every: z.boolean().optional() })) })
        .parse(JSON.parse(String(init?.body)));
      return {
        records: b.records.map((r) =>
          r.every === true ? { kind: r.kind, id: r.id, versions: [] } : { kind: r.kind, id: r.id, filed: null }
        )
      };
    }
    if (path === '/api/accounts/c1')
      return { id: 'c1', companyLabel: `co_${'c1'.repeat(32)}`, contractAddress: ACCOUNT };
    if (path === '/api/accounts/c1/directory') return { filings: kr.filings };
    /* The company's records: the pool filed, entered by the seat that filed it, and the chain holding no anchor yet. */
    if (path.startsWith('/api/accounts/c1/manifest/tree/pending?root=')) {
      if (kr.filed === null || kr.filedBy === null) return { entries: [] };
      const { signManifestEntry, vaultRecordEntry } = await import('vaults-core/midnight/record-manifest.js');
      const pool = fromWire(kr.filed, { vault: VAULT, record: 'pool' }).sealed;
      return { entries: [signManifestEntry('c1', vaultRecordEntry('pool', pool), kr.filedBy)] };
    }
    /* Nothing anchored: every record proven absent from the empty tree. */
    if (path === '/api/accounts/c1/manifest/tree/proofs') {
      const b = z
        .object({ records: z.array(z.unknown()), kinds: z.array(z.unknown()) })
        .parse(JSON.parse(String(init?.body)));
      return { records: b.records.map(() => null), kinds: b.kinds.map(() => []), older: [], proof: { siblings: [] } };
    }
    if (path === '/api/accounts/c1/call-state')
      return { account: 'c0'.repeat(32), accountState: '00'.repeat(32), parameters: '', blockHash: 'b' };
    throw new Error(`no answer for ${path}`);
  };
  /* The page's one transport and its older name are the same function, as in the product. */
  return { ...(await real<typeof ServiceTransport>()), api, serviceCall: api };
});
vi.mock('./vault-builder.js', () => ({
  theVaultBuilder: async () => ({
    /* A note's commitment, worked out from the note alone, as the worker does. */
    commitments: async (i: { vault: string; coin: { nonce: string; token: string; value: string } }) => ({
      output: '',
      held: `h${i.vault.slice(0, 2)}${i.coin.nonce.slice(2)}`
    }),
    paymentsFit: async () => ({ of: 'fits' }),
    ownChainCopy: async (i: { vault: string }) => {
      if (kr.copyFailsOnce.delete(i.vault.toLowerCase())) throw new Error('the indexer did not answer');
      return { commitment: null, parts: kr.copyOnChain };
    },
    /* Where the account records each seat's retirement, as the worker makes the key: one per seat. */
    retiredSeatKeys: async (seats: readonly string[]) => seats.map((s) => `r${s.slice(1)}`),
    ownSeat: async () => {
      kr.ownSeatAsked += 1;
      return kr.ownSeat;
    },
    /* The leaf each directory entry's opening makes, as the worker works it out with the account's own compiled `signerLeaf`. */
    seatOpenings: async (input: { openings: readonly { publicKey: string; scope: string; blinding: string }[] }) => {
      const { leafOfTheContract } = await import('vaults-web-shared/testing/directory-seats.js');
      return { openings: input.openings.map((o) => ({ leaf: leafOfTheContract(o), tag: null })) };
    },
    /* The account's own heads, and its history at the wallet's indexer: the stand-in chain holds no anchor. */
    anchorHeads: async (i: { after: unknown[] }) => ({
      after: i.after.map(() => '00'.repeat(32)),
      seats: i.after.map(() => null)
    }),
    /* A chain holding no anchor: no head landed, and who holds the account named for an anchor nobody here sends. */
    anchorsOnChain: async () => ({
      landed: [],
      now: { approvals: 1, signerRoot: '00'.repeat(32), signers: ['00'.repeat(32)] },
      seatsNow: ['00'.repeat(32)],
      removals: {},
      lastRemoval: null
    }),
    /* The vault worker's rebuild of the vault's notes, naming what a test says the records name. */
    vaultRebuilt: async () => {
      if (kr.rebuilt === null) throw new Error('no rebuild stood in here');
      return { held: kr.rebuilt, unexplained: [], copy: null, said: [] };
    },
    vaultOnChain: async (i: { vault: string; indexer: { indexerUri: string } }) => {
      kr.readHere.push(`${i.vault} at ${i.indexer.indexerUri}`);
      kr.chainAsks.push(i.vault);
      const view = kr.viewOf[i.vault] ?? kr.view;
      if (view instanceof Error) throw view;
      return view;
    },
    vaultsOnChain: async (i: { vaults: readonly string[]; indexer: { indexerUri: string } }) => {
      kr.chainAsks.push(i.vaults.join(','));
      return i.vaults.map((vault) => {
        kr.readHere.push(`${vault} at ${i.indexer.indexerUri}`);
        const view = kr.viewOf[vault] ?? kr.view;
        if (view instanceof Error) throw view;
        return view;
      });
    }
  })
}));

const commitmentOf = (nonce: string) => `h${VAULT.slice(0, 2)}${nonce.slice(2)}`;
/** A row for a token: private where `shielded` is given (its token), else a public-only token named by `publicToken`. */
const asset = (symbol: string, decimals: number, shielded: string | null, publicToken = '00'.repeat(32)): Asset => ({
  code: shielded ?? publicToken,
  symbol,
  name: symbol,
  decimals,
  ledger: { shielded, unshielded: shielded === null ? publicToken : null },
  enabled: true,
  sortOrder: symbol.length
});
const registryOf = (list: Asset[]): AssetRegistry => ({
  all: () => list,
  enabled: () => list,
  find: (c) => list.find((a) => a.code === c) ?? null,
  require: (c) => list.find((a) => a.code === c)!
});
const REGISTRY = registryOf([asset('TDUST', 6, TOKEN), asset('OTHER', 2, OTHER_TOKEN), asset('NIGHT', 6, null)]);

/** The service's records route: a filing is kept as it arrived, and the newest is handed back. */
const stubRecords = () =>
  vi.stubGlobal('fetch', async (path: string, init: { method: string; body?: string }) => {
    const body = (b: unknown, status = 200) => ({ status, json: async () => b });
    if (init.method === 'PUT') {
      if (kr.refusePut) return body({ error: 'a viewer files no vault record' }, 403);
      const { wire } = fromWire(JSON.parse(init.body!), { vault: VAULT, record: 'pool' });
      kr.filed = wire;
      return body({ filed: true, record: 'pool', version: wire.version, digest: wire.digest }, 201);
    }
    if (path === `/api/accounts/acc_private/vaults/${VAULT}/records/pool`)
      return body({ record: 'pool', filed: kr.filed });
    return body({ error: 'no such route' }, 404);
  });

/* Its proof sealed under the company's viewing key, which this device unwraps. */
const ENTRY = directoryEntryMade({
  company: 'c1',
  person: 'u1',
  committeeKey: COMMITTEE_KEY,
  opening: OPENING,
  signingSecret: SIGNING.secret,
  viewingKey: '5e'.repeat(32) as Hex,
  signed: signDirectoryEntry(PRIYA, LABEL, ACCOUNT, new Uint8Array(32).fill(0x11), SIGNING.publicKey, SEAT)
});
/* Her records key for her seat, as her wallet signed it in the same press: the roster carries it. */
const ATTESTED = signRecordsKey(PRIYA, LABEL, ACCOUNT, new Uint8Array(32).fill(0x11), SEAT);
const VAULT_KEYS = {
  committeeKey: COMMITTEE_KEY,
  recordsKey: ATTESTED.recordsKey,
  recordsKeySeat: SEAT,
  recordsKeyStatement: ATTESTED.signature
};

/* The records key Priya's wallet gives for the company: her directory entry names it, and the pool is wrapped to it under her seat. */
const COMPANY_KEY = '11'.repeat(32);
const RECORDS = recordsKeypairFrom(new Uint8Array(32).fill(0x11));

/** The pool filed by `filer`, wrapped under `seat` to `to`, holding `notes`. */
async function filePool(
  notes: { nonce: Hex; token: Hex; value: bigint }[],
  filer = SIGNING,
  to = RECORDS.publicKey,
  seat = SEAT
) {
  const store = new HttpSealedPoolStore(
    'pool',
    storeReachOver(
      readRoutesOverSend(
        serviceAnswered(() => 'u1'),
        { directory: 'empty', newest: 'none-entered' }
      ),
      'acc_private',
      manifestKept().manifest
    ),
    filer.secret,
    async () => () => null
  );
  kr.filedBy = filer.secret;
  await new SealedNotePool(store, { signerId: seat, wrappingSecret: RECORDS.secret }, async () => [
    { id: seat, wrappingPublicKey: to }
  ]).create(VAULT, { notes });
}

const NOTES = [
  { nonce: '01'.repeat(32) as Hex, token: TOKEN as Hex, value: 1_250_000n },
  { nonce: '02'.repeat(32) as Hex, token: TOKEN as Hex, value: 250_000n },
  { nonce: '03'.repeat(32) as Hex, token: 'c9'.repeat(32) as Hex, value: 7n },
  { nonce: '04'.repeat(32) as Hex, token: OTHER_TOKEN as Hex, value: 12_345n }
];
const chainHolding = (notes: typeof NOTES) => ({
  onChain: true,
  notesFromThisBuild: true,
  notes: notes.map((n) => commitmentOf(n.nonce))
});

/** What a read found, when it found amounts. */
function heldOf(answer: Awaited<ReturnType<typeof ReadVaultPrivateMoney>>) {
  if (answer.of !== 'held') throw new Error(`the read found ${answer.of}, not amounts`);
  return answer;
}
const COULD_NOT = (why: string) => ({ of: 'unreadable', why });

async function load() {
  vi.resetModules();
  return import('./vault-private-money.js');
}
beforeEach(() => {
  kr.signedIn = 'u1';
  kr.released = 0;
  kr.keysAsked = 0;
  kr.copyOnChain = null;
  kr.copiesReleased = false;
  kr.copyFailsOnce = new Set();
  kr.filed = null;
  kr.asked = [];
  kr.companyKey = COMPANY_KEY;
  kr.ownSeat = SEAT;
  kr.readHere = [];
  kr.adopted = false;
  kr.rebuilt = null;
  kr.refusePut = false;
  kr.holdersFail = null;
  kr.shown = 0;
  kr.ownSeatAsked = 0;
  kr.alsoAdopted = [];
  kr.viewOf = {};
  kr.chainAsks = [];
  kr.recordsAsked = [];
  kr.failJoined = false;
  kr.indexer = {
    indexerUri: 'https://indexer.wallet.example/api/v3/graphql',
    indexerWsUri: 'wss://indexer.wallet.example/api/v3/graphql/ws'
  };
  kr.filings = [{ company: 'c1', version: 1, change: { kind: 'claim', entry: ENTRY } }];
  kr.seated = [SEAT];
  kr.committee = [COMMITTEE_KEY];
  kr.keys = { signingSecret: SIGNING.secret };
  kr.roster = {
    id: 'c1',
    signers: [
      {
        id: 's1',
        userId: 'u1',
        name: 'Priya',
        status: 'active',
        signingPublicKey: SIGNING.publicKey,
        wrappingPublicKey: WRAPPING.publicKey,
        vaultKeys: VAULT_KEYS
      }
    ]
  };
  kr.view = chainHolding(NOTES);
  stubRecords();
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("a vault's private money, read on this device", () => {
  /* RED WHEN: the notes of one token are not summed, a note of another token is counted, an amount is made with another asset's decimals or symbol, or with the token where its symbol goes, is not private, the amounts are not in the registry's order, or a currency it holds none of is listed. */
  it('sums the notes of each private token, as private amounts of that asset, and lists only what it holds', async () => {
    await filePool(NOTES);
    const { readVaultPrivateMoney } = await load();
    /* The kit's own module as the adapter reached it, after the reset. */
    const { formatTokenAmount, visibilityOf } = await import('vaults-ui/format/token-amount');
    const answer = await readVaultPrivateMoney('u1', aViewOf('c1'), VAULT, { registry: REGISTRY });
    /* RED WHEN: a balance read as a page loads goes through the read that opens the wallet's window by itself. */
    expect(kr.keysAsked).toBe(0);
    expect(heldOf(answer).amounts.map((a) => [a.symbol, visibilityOf(a), formatTokenAmount(a, 'en')])).toEqual([
      ['TDUST', 'private', '1.5'],
      ['OTHER', 'private', '123.45']
    ]);
    const without = await readVaultPrivateMoney('u1', aViewOf('c1'), VAULT, {
      registry: registryOf([asset('TDUST', 6, TOKEN), asset('NIGHT', 6, null), asset('NONE', 2, 'c8'.repeat(32))])
    });
    expect(heldOf(without).amounts.map((a) => a.symbol)).toEqual(['TDUST']);
  });

  /* RED WHEN: a vault holding money in a token the app's list of assets does not name shows that money as nothing, or adds it to another token, or is not counted, or counts a token twice for two notes of it, or counts a token it holds none of. */
  it('counts the tokens it holds that no asset names, one for each token, and shows no figure for them', async () => {
    const extra = { nonce: '05'.repeat(32) as Hex, token: 'c9'.repeat(32) as Hex, value: 3n };
    const zero = { nonce: '06'.repeat(32) as Hex, token: 'ca'.repeat(32) as Hex, value: 0n };
    const notes = [...NOTES, extra, zero];
    kr.view = chainHolding(notes);
    await filePool(notes);
    const { readVaultPrivateMoney } = await load();
    const answer = heldOf(await readVaultPrivateMoney('u1', aViewOf('c1'), VAULT, { registry: REGISTRY }));
    expect(answer.unrecognised).toBe(1);
    expect(answer.amounts.map((a) => a.symbol)).toEqual(['TDUST', 'OTHER']);
    /* Naming that token in the list of assets makes it an amount and leaves nothing to count. */
    const named = heldOf(
      await readVaultPrivateMoney('u1', aViewOf('c1'), VAULT, {
        registry: registryOf([
          asset('TDUST', 6, TOKEN),
          asset('OTHER', 2, OTHER_TOKEN),
          asset('NINE', 0, 'c9'.repeat(32))
        ])
      })
    );
    expect(named.unrecognised).toBe(0);
    expect(named.amounts.map((a) => a.symbol)).toEqual(['TDUST', 'OTHER', 'NINE']);
  });

  /* RED WHEN: the chain is not asked for the vault named, through the company's own vault route. */
  it("reads the vault it was given on this device, at the indexer the person's own wallet names, and never asks the service", async () => {
    await filePool(NOTES);
    const { readVaultPrivateMoney } = await load();
    expect((await readVaultPrivateMoney('u1', aViewOf('c1'), VAULT, { registry: REGISTRY })).of).toBe('held');
    /* RED WHEN: the vault's notes are read from the service's route, or from any indexer but the wallet's, or for another vault. */
    expect(kr.readHere.length).toBeGreaterThan(0);
    expect(new Set(kr.readHere)).toEqual(new Set([`${VAULT} at ${kr.indexer!.indexerUri}`]));
    expect(kr.asked.filter((p) => p.endsWith('/chain'))).toEqual([]);
    /* RED WHEN: a wallet that names no indexer has the vault read somewhere else, or its money shown as read. */
    kr.indexer = null;
    kr.readHere = [];
    expect(await readVaultPrivateMoney('u1', aViewOf('c1'), VAULT, { registry: REGISTRY })).toEqual(COULD_NOT('chain'));
    expect(kr.readHere).toEqual([]);
  });

  /* RED WHEN: a pool the chain contradicts is summed or shown as a failed read; or a chain that cannot be read, or is read off a ledger of another shape, is taken as holding the pool's notes, or either is shown for the other. */
  it('says the record is not believed when it claims a note the chain does not hold, and says why it could not read when the chain cannot say', async () => {
    await filePool(NOTES);
    const { readVaultPrivateMoney } = await load();
    for (const [name, view, found] of [
      ['chain holds fewer', chainHolding(NOTES.slice(1)), { of: 'not-believed' }],
      ['another shape', { ...chainHolding(NOTES), notesFromThisBuild: false }, COULD_NOT('layout')],
      ['not on the chain', { onChain: false }, COULD_NOT('chain')],
      ['the service fails', new Error('down'), COULD_NOT('chain')]
    ] as const) {
      kr.view = view;
      expect(await readVaultPrivateMoney('u1', aViewOf('c1'), VAULT, { registry: REGISTRY }), name).toEqual(found);
    }
  });

  /* RED WHEN: a wallet that did not answer the ask of who holds the company is shown as a network that could not be reached, or as a record not believed. */
  it('says the wallet did not answer when its ask of who holds the company is declined, closed or silent', async () => {
    await filePool(NOTES);
    const { readVaultPrivateMoney } = await load();
    /* The wallet's refusal as the adapter, loaded afresh, knows it. */
    const { WalletClosed } = await import('vaults-web-shared/wallet-sign-in.js');
    for (const refusal of [{ of: 'declined' }, { of: 'window-gone' }, { of: 'silent' }] as const) {
      kr.holdersFail = new WalletClosed(refusal, 'the wallet did not answer');
      expect(await readVaultPrivateMoney('u1', aViewOf('c1'), VAULT, { registry: REGISTRY }), refusal.of).toEqual(
        COULD_NOT('wallet-refused')
      );
    }
    /* A wallet window is not opened to ask again: the read only reports. */
    expect(kr.released).toBe(0);
  });

  /* RED WHEN: a note the chain holds and nothing on this device names - anyone's deposit - stops the read: one stranger would hide a funded vault's money. */
  it("reads the pool's notes when the chain also holds a note nothing here names, and does not count that note", async () => {
    await filePool(NOTES);
    const { readVaultPrivateMoney } = await load();
    kr.view = { ...chainHolding(NOTES), notes: [...chainHolding(NOTES).notes, 'hffff'] };
    const { visibilityOf: _v, formatTokenAmount } = await import('vaults-ui/format/token-amount');
    const answer = await readVaultPrivateMoney('u1', aViewOf('c1'), VAULT, { registry: REGISTRY });
    expect(heldOf(answer).amounts.map((a) => [a.symbol, formatTokenAmount(a, 'en')])).toEqual([
      ['TDUST', '1.5'],
      ['OTHER', '123.45']
    ]);
  });

  /* RED WHEN: a note the chain holds that the vault's records name, and this device's pool does not hold, is not counted: a deposit made from another signer's device is out of reach here. */
  it("counts a note the vault's records name that this device's pool does not hold, and still counts nothing nothing names", async () => {
    await filePool(NOTES);
    const { readVaultPrivateMoney } = await load();
    const other = { nonce: 'f1'.repeat(32), token: TOKEN, value: '500000' };
    kr.adopted = true;
    kr.rebuilt = [...NOTES, other].map((n) => ({
      nonce: n.nonce,
      token: n.token,
      value: String(n.value),
      held: commitmentOf(n.nonce),
      output: ''
    }));
    kr.view = {
      ...chainHolding(NOTES),
      notes: [...chainHolding(NOTES).notes, commitmentOf(other.nonce), 'hffff'],
      account: 'c0'.repeat(32),
      started: true,
      retired: false,
      everCreated: [],
      nonceCommitment: '5c'.repeat(32),
      splitJournal: []
    };
    const { formatTokenAmount } = await import('vaults-ui/format/token-amount');
    /* The read counts what the rebuild found, and files nothing: the filing is owed to a seat action in the wallet. */
    const answer = await readVaultPrivateMoney('u1', aViewOf('c1'), VAULT, { registry: REGISTRY });
    expect(heldOf(answer).amounts.map((a) => [a.symbol, formatTokenAmount(a, 'en')])).toEqual([
      ['TDUST', '2'],
      ['OTHER', '123.45']
    ]);
    /* RED WHEN: a read of a vault's private money files the rebuilt pool, signed on the page with the seat's secret. */
    expect(kr.filed?.version).toBe(1);
  });

  /* RED WHEN: a vault whose pool was never opened and whose chain holds no note is shown as a failed read, or as holding an amount of zero in each token. */
  it('says nothing is held yet for a vault whose pool was never opened and which holds no note', async () => {
    kr.view = chainHolding([]);
    const { readVaultPrivateMoney } = await load();
    expect(await readVaultPrivateMoney('u1', aViewOf('c1'), VAULT, { registry: REGISTRY })).toEqual({
      of: 'nothing-yet'
    });
  });

  /* RED WHEN: a vault with no pool on this device, whose chain holds a note, is shown as holding nothing yet: money may be there that this device cannot see. */
  it("says it could not read, never nothing held, when the chain holds a note and this device has no record of the vault's notes", async () => {
    kr.view = chainHolding(NOTES.slice(0, 1));
    const { readVaultPrivateMoney } = await load();
    expect(await readVaultPrivateMoney('u1', aViewOf('c1'), VAULT, { registry: REGISTRY })).toEqual(
      COULD_NOT('record')
    );
  });

  /* RED WHEN: a pool filed by a key no seat of the company holds, or by a seat no longer seated, is believed, or is shown as a failed read instead of a record not believed. */
  it('says the record was not believed when a stranger or a seat no longer seated filed it', async () => {
    const { readVaultPrivateMoney } = await load();
    await filePool(NOTES, newSigningKeypair());
    expect(
      await readVaultPrivateMoney('u1', aViewOf('c1'), VAULT, { registry: REGISTRY }),
      'filed by a stranger'
    ).toEqual({ of: 'not-believed' });
    kr.filed = null;
    await filePool(NOTES);
    kr.seated = [];
    expect(
      await readVaultPrivateMoney('u1', aViewOf('c1'), VAULT, { registry: REGISTRY }),
      'filed by a seat no longer seated'
    ).toEqual({ of: 'not-believed' });
  });

  /* RED WHEN: the pool is opened with anything but the records key this signer's wallet released, under their own seat - the roster's wrapping secret, another company key or another seat - or a pool filed by a key no directory entry names, or by a seat no longer seated, is believed. */
  it("opens the pool only with the records key this signer's wallet released, under their own seat, and believes only a seat the directory names and the chain holds now", async () => {
    await filePool(NOTES);
    const { readVaultPrivateMoney } = await load();
    kr.companyKey = '22'.repeat(32);
    expect(
      await readVaultPrivateMoney('u1', aViewOf('c1'), VAULT, { registry: REGISTRY }),
      'another company key'
    ).toEqual(COULD_NOT('other'));
    kr.companyKey = null;
    expect(
      await readVaultPrivateMoney('u1', aViewOf('c1'), VAULT, { registry: REGISTRY }),
      'no company key released in this tab'
    ).toEqual(COULD_NOT('no-keys'));
    /* RED WHEN: reading a vault's money opens a wallet window to release the company key. */
    expect(kr.released, 'a read opened a wallet window').toBe(0);
    kr.companyKey = COMPANY_KEY;
    /* RED WHEN: a seat whose signing key no believed directory entry names reads the pool under some other seat. */
    kr.keys = { signingSecret: newSigningKeypair().secret };
    expect(await readVaultPrivateMoney('u1', aViewOf('c1'), VAULT, { registry: REGISTRY }), 'another seat').toEqual(
      COULD_NOT('other')
    );
    kr.keys = { signingSecret: SIGNING.secret };
    expect(
      await readVaultPrivateMoney('u1', aViewOf('c1'), VAULT, { registry: REGISTRY }),
      "the same pool, with this signer's own records key"
    ).toMatchObject({ of: 'held' });
    /* A pool wrapped to the roster's key, as before this change, does not open. */
    kr.filed = null;
    await filePool(NOTES, SIGNING, WRAPPING.publicKey, 's1');
    expect(
      await readVaultPrivateMoney('u1', aViewOf('c1'), VAULT, { registry: REGISTRY }),
      'wrapped to the roster key'
    ).toEqual(COULD_NOT('other'));
  });

  /* RED WHEN: a read asks the wallet to release the company key, or a deposit that may ask does not, or the seat it gives is not this signer's own. */
  it("gives this signer's seat and records with the company key this tab holds, asking the wallet for it only when the caller may", async () => {
    const { seatAndRecordsHere } = await load();
    kr.companyKey = null;
    let asked = 0;
    expect(await seatAndRecordsHere('u1', aViewOf('c1')), 'a read with no company key').toBe('no-keys-here');
    const here = await seatAndRecordsHere('u1', aViewOf('c1'), async () => {
      asked += 1;
      kr.companyKey = COMPANY_KEY;
    });
    expect(asked).toBe(1);
    expect(typeof here === 'string' ? here : [here.mine.signerId, here.company, here.account, here.companyKey]).toEqual(
      [SEAT.toLowerCase(), LABEL, ACCOUNT, COMPANY_KEY]
    );
    expect(
      await seatAndRecordsHere('u1', aViewOf('c1'), async () => {
        asked += 1;
      }),
      'a key already held is not asked for again'
    ).not.toBe('no-keys-here');
    expect(asked).toBe(1);
    kr.signedIn = 'u2';
    expect(
      await seatAndRecordsHere('u1', aViewOf('c1'), async () => {
        asked += 1;
      }),
      'another person'
    ).toBe('not-signed-in');
    expect(asked).toBe(1);
  });

  /* RED WHEN: a deposit's ask of the wallet carries no copy of this seat's off the chain, or asks again once copies are held. */
  it("asks the wallet with this seat's copy of each adopted vault's secret off the chain, until it holds them", async () => {
    const { seatAndRecordsHere } = await load();
    kr.adopted = true;
    kr.copyOnChain = Array.from({ length: 37 }, (_, i) => (i === 0 ? '01'.padEnd(64, '0') : '00'.repeat(32)));
    const asked: unknown[] = [];
    const release = async (copies: unknown) => {
      asked.push(copies);
    };
    await seatAndRecordsHere('u1', aViewOf('c1'), release);
    expect(asked).toEqual([[{ vault: VAULT, reader: SEAT.toLowerCase(), parts: kr.copyOnChain }]]);
    kr.copiesReleased = true;
    await seatAndRecordsHere('u1', aViewOf('c1'), release);
    expect(asked).toHaveLength(1);
  });

  /* RED WHEN: a vault whose copy could not be read is held as gathered, so this tab never asks for it again, or its failure stops its sibling vault's copy, or goes unsaid. */
  it("asks again for a vault whose copy could not be read, says it unread with why, and still hands in its sibling's copy", async () => {
    const { seatAndRecordsHere } = await load();
    const SIBLING = 'ef'.repeat(32);
    kr.adopted = true;
    kr.alsoAdopted = [SIBLING];
    kr.viewOf = { [SIBLING]: chainHolding([]) };
    kr.copyOnChain = Array.from({ length: 37 }, (_, i) => (i === 0 ? '01'.padEnd(64, '0') : '00'.repeat(32)));
    kr.copyFailsOnce = new Set([VAULT.toLowerCase()]);
    const asked: string[][] = [];
    const release = async (copies: readonly { vault: string }[]) => {
      asked.push(copies.map((c) => c.vault));
      kr.copiesReleased = true;
    };
    const first = await seatAndRecordsHere('u1', aViewOf('c1'), release);
    if (typeof first === 'string') throw new Error(`no seat: ${first}`);
    expect(asked).toEqual([[SIBLING.toLowerCase()]]);
    expect([...first.unread].map(([v, e]) => [v, e instanceof Error ? e.message : e])).toEqual([
      [VAULT.toLowerCase(), 'the indexer did not answer']
    ]);
    const second = await seatAndRecordsHere('u1', aViewOf('c1'), release);
    if (typeof second === 'string') throw new Error(`no seat: ${second}`);
    expect(asked).toEqual([[SIBLING.toLowerCase()], [VAULT.toLowerCase(), SIBLING.toLowerCase()]]);
    expect(second.unread.size).toBe(0);
    await seatAndRecordsHere('u1', aViewOf('c1'), release);
    expect(asked, 'every copy held, nothing is asked again').toHaveLength(2);
  });

  /* RED WHEN: a read of the company's spending policies is given no seat leaf or no company key set, so it must work them out again beside this one. */
  it("gives the seat's leaf and the company's key set with the seat and records", async () => {
    const { seatAndRecordsHere } = await load();
    const here = await seatAndRecordsHere('u1', aViewOf('c1'));
    if (typeof here === 'string') throw new Error(`no seat: ${here}`);
    expect(here.leaf).toBe(SEAT.toLowerCase());
    expect(here.leaf).toBe(here.mine.signerId);
    expect(typeof here.viewingKey).toBe('object');
    expect(Object.keys(here.viewingKey).length).toBeGreaterThan(0);
  });

  it("gives a read the seat's public half and records that file nothing, and never the seat's secrets", async () => {
    await filePool(NOTES);
    const { seatAndRecordsHere } = await load();
    const here = await seatAndRecordsHere('u1', aViewOf('c1'));
    if (typeof here === 'string') throw new Error(`no seat: ${here}`);
    /* RED WHEN: the seat's signing secret or blinding reaches what a read is given, or its leaf is worked out from them. */
    const given = JSON.stringify(here, (_k, v) => (v instanceof Uint8Array ? Buffer.from(v).toString('hex') : v));
    expect(given).not.toContain(SIGNING.secret);
    expect(given).not.toContain(OPENING.blinding);
    expect(Object.keys(here)).not.toContain('signingSecret');
    expect(kr.ownSeatAsked).toBe(0);
    expect(kr.shown).toBe(1);
    /* The seat is the one the believed directory names for this signer's public key. */
    expect(here.mine.signerId).toBe(SEAT.toLowerCase());
    /* RED WHEN: the records a read is given can file a version. */
    const pool = await here.records('pool').get(VAULT);
    await expect(here.records('pool').put(VAULT, { ...pool!, version: pool!.version + 1 })).rejects.toThrow(
      /a read files nothing/
    );
    expect(kr.filed?.version).toBe(1);
  });

  /* RED WHEN: somebody else signed in, or no keys for the company on this device, reads anything, or no keys is shown as a record not believed; or two assets naming one private token are read as either. */
  it("reads nothing for another person, says no keys without this company's keys, and reads nothing when two assets name one token", async () => {
    await filePool(NOTES);
    const { readVaultPrivateMoney } = await load();
    kr.signedIn = 'u2';
    expect(await readVaultPrivateMoney('u1', aViewOf('c1'), VAULT, { registry: REGISTRY }), 'another person').toEqual(
      COULD_NOT('other')
    );
    kr.signedIn = 'u1';
    kr.keys = null;
    expect(await readVaultPrivateMoney('u1', aViewOf('c1'), VAULT, { registry: REGISTRY }), 'no keys').toEqual(
      COULD_NOT('no-keys')
    );
    kr.keys = { signingSecret: SIGNING.secret };
    expect(
      await readVaultPrivateMoney('u1', aViewOf('c1'), VAULT, {
        registry: registryOf([asset('A', 6, TOKEN), asset('B', 6, TOKEN.toUpperCase())])
      }),
      'one token twice'
    ).toEqual(COULD_NOT('other'));
  });
});

/* A second vault the account adopted: no pool of it is filed, and the chain holds no note of it. */
const SECOND = 'cd'.repeat(32);
const amountsOf = (a: Awaited<ReturnType<typeof ReadVaultPrivateMoney>>) => heldOf(a).amounts.map((x) => x.symbol);

describe("every adopted vault's private money, read through one view of the company", () => {
  beforeEach(() => {
    kr.adopted = true;
    kr.alsoAdopted = [SECOND];
    kr.viewOf = { [SECOND]: chainHolding([]) };
  });

  /* RED WHEN: a vault's records are read apart from the other adopted vaults', or one vault's money is taken from or for another's. */
  it("reads every adopted vault's records in one ask, and still finds each vault's money on its own", async () => {
    await filePool(NOTES);
    const { readVaultPrivateMoney } = await load();
    const view = aViewOf('c1');
    /* One vault read after the other, as tiles drawn at different times read them. */
    expect(amountsOf(await readVaultPrivateMoney('u1', view, VAULT, { registry: REGISTRY }))).toEqual([
      'TDUST',
      'OTHER'
    ]);
    expect(await readVaultPrivateMoney('u1', view, SECOND, { registry: REGISTRY })).toEqual({ of: 'nothing-yet' });
    expect(kr.recordsAsked).toEqual([[VAULT, SECOND]]);
  });

  /* RED WHEN: one vault's record that is not believed, or whose chain read fails, is shown as nothing held, or stops another vault's money being shown. */
  it("says a vault's record not believed, or its read failed, for that vault alone", async () => {
    await filePool(NOTES);
    const { readVaultPrivateMoney } = await load();
    for (const [name, chain, found] of [
      ['the chain holds fewer of its notes', chainHolding(NOTES.slice(1)), { of: 'not-believed' }],
      ['its read on the chain fails', new Error('down'), COULD_NOT('chain')]
    ] as const) {
      kr.viewOf = { [SECOND]: chainHolding([]), [VAULT]: chain };
      const view = aViewOf('c1');
      const [first, second] = await Promise.all(
        [VAULT, SECOND].map((v) => readVaultPrivateMoney('u1', view, v, { registry: REGISTRY }))
      );
      expect(first, name).toEqual(found);
      expect(second, name).toEqual({ of: 'nothing-yet' });
    }
  });

  /* RED WHEN: a joined read of every vault's records that fails is taken as each vault's answer, so one vault's fault fails every tile, or is not asked again vault by vault. */
  it("asks each vault's records alone after the joined read of them fails", async () => {
    await filePool(NOTES);
    kr.failJoined = true;
    const { readVaultPrivateMoney } = await load();
    const view = aViewOf('c1');
    const [first, second] = await Promise.all(
      [VAULT, SECOND].map((v) => readVaultPrivateMoney('u1', view, v, { registry: REGISTRY }))
    );
    expect(amountsOf(first!)).toEqual(['TDUST', 'OTHER']);
    expect(second).toEqual({ of: 'nothing-yet' });
    expect(kr.recordsAsked[0]).toEqual([VAULT, SECOND]);
    expect(kr.recordsAsked.slice(1).every((vaults) => vaults.length === 1)).toBe(true);
  });

  /* RED WHEN: a vault is read on the chain alone, or a press to read again reads from what the read before it was answered. */
  it('reads every vault on the chain in one ask, and once more for each press to read again', async () => {
    await filePool(NOTES);
    const { readVaultPrivateMoney } = await load();
    const { vaultReadAgainIn } = await import('./filing-judge.js');
    const view = aViewOf('c1');
    const both = (round: number) =>
      Promise.all([VAULT, SECOND].map((v) => readVaultPrivateMoney('u1', view, v, { registry: REGISTRY, round })));
    await both(0);
    expect(kr.chainAsks).toEqual([`${VAULT},${SECOND}`]);
    const round = vaultReadAgainIn(view);
    const [first] = await both(round);
    expect(amountsOf(first!)).toEqual(['TDUST', 'OTHER']);
    expect(kr.chainAsks).toEqual([`${VAULT},${SECOND}`, `${VAULT},${SECOND}`]);
  });

  /* RED WHEN: what one view read of the seat or the records is kept past its end, or answers a read through another view. */
  it('keeps nothing of a view that ended, and reads afresh through the next', async () => {
    await filePool(NOTES);
    const { readVaultPrivateMoney } = await load();
    const view = aViewOf('c1');
    expect(amountsOf(await readVaultPrivateMoney('u1', view, VAULT, { registry: REGISTRY }))).toEqual([
      'TDUST',
      'OTHER'
    ]);
    view.end('the page moved on');
    expect((await readVaultPrivateMoney('u1', view, VAULT, { registry: REGISTRY })).of).toBe('unreadable');
    const asked = kr.recordsAsked.length;
    expect(amountsOf(await readVaultPrivateMoney('u1', aViewOf('c1'), VAULT, { registry: REGISTRY }))).toEqual([
      'TDUST',
      'OTHER'
    ]);
    expect(kr.recordsAsked.length).toBe(asked + 1);
  });
});
