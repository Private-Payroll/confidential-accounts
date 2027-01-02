/** The doubles the tests of a step's view of the company share: its service in memory, its doors, the held read, the judge and the placeholders. */
import type { Hex } from 'vaults-core/core/crypto.js';
import type { SignedProposalFiling } from 'vaults-core/core/proposal-filing.js';
import type { AnchorsOnChain } from 'vaults-core/midnight/account-anchors-read.js';
import type { ManifestEntry } from 'vaults-core/midnight/record-manifest.js';
import type { TreeHeader } from 'vaults-core/midnight/record-tree-headers.js';
import type { HeldVersion } from 'vaults-core/midnight/records-held.js';
import type { DirectoryFiling } from 'vaults-core/midnight/seat-directory.js';
import type { VaultNotes } from 'vaults-core/midnight/vault-notes.js';

import { type CompanyView, companyViewFor, type HeldReader, viewHeldOver } from './company-view.js';
import type { ViewDoors } from './company-view-doors.js';
import { CompanyChangedMeanwhile } from './company-view-probe.js';
import type { TreeService } from './record-entered-here.js';
import type { AnchorDoors, ReadHere } from './records-anchored-here.js';
import { type ServiceCall, serviceSource } from './records-source.js';
import type { FreshJudge } from './sealed-store-reach.js';
import { aOneSeatDirectory } from './testing/a-companys-records-read-here.js';
import type { RecordsHeldHere } from './vault-page-doors.js';

/** A judge that believes every filing it is asked about. */
export const believeAll: FreshJudge = async () => () => null;

/** A vault that holds no notes. */
export const NO_NOTES: VaultNotes = { notes: [] };

/** The chain as a company shows when nothing has landed: one approval needed, no seats, no deploy and no run vouching. */
export const NOTHING_LANDED: AnchorsOnChain = {
  landed: [],
  now: { approvals: 1, signerRoot: '', signers: [] },
  seatsNow: [],
  deployed: null,
  vouching: [],
  removals: {},
  lastRemoval: null
};

/** A held read that is never made: a test that reaches it is told so. */
export const noHeldRead: HeldReader = async () => {
  throw new Error('no held read here');
};

/** The doors of a view that reads `holders`, the chain showing nothing landed and the builder no heads, each as `over` gives it instead. */
export const aViewDoors = <H>(holders: () => Promise<H>, over: Partial<ViewDoors<H>> = {}): ViewDoors<H> => ({
  holders,
  onChain: async () => NOTHING_LANDED,
  builder: { anchorHeads: async () => ({ after: [], seats: [], holderSeats: [] }) },
  ...over
});

/** Why a settled write was refused; throws when it was not refused. */
export const reasonOf = (outcome: PromiseSettledResult<unknown>): unknown => {
  if (outcome.status !== 'rejected') throw new Error('this write was not refused');
  return outcome.reason;
};

/** What a refusal says; throws when it is not an error. */
export const messageOf = (reason: unknown): string => {
  if (!(reason instanceof Error)) throw new Error('this refusal is not an error');
  return reason.message;
};

/** A proposal filing as a seat signs it, every field a placeholder, with the salt that goes with it: what a filing's route is told. */
export const aProposalFilingBody = (): { proposal: SignedProposalFiling; salt: string; entries: ManifestEntry[] } => ({
  proposal: {
    id: 'prp_2',
    digest: '00'.repeat(32),
    chainId: '11'.repeat(32),
    keyEpoch: 0,
    createdAt: '2026-01-01T00:00:00.000Z',
    sealed: { iv: '22'.repeat(12), tag: '33'.repeat(16), body: '44' },
    filedBy: { publicKey: '55'.repeat(32), signature: '66'.repeat(64) }
  },
  salt: '77'.repeat(32),
  entries: []
});

export const COMPANY = 'c1';

const notRead = (what: string) => async (): Promise<never> => {
  throw new Error(`this test never reads ${what}`);
};

/** A company's record tree a test never reads: every read refused by name. */
export const NO_TREE: TreeService = {
  headersAfter: notRead("the tree's headers"),
  fileHeader: notRead('a header filed'),
  proofs: notRead("the tree's proofs"),
  pending: notRead("the tree's pending entries")
};

/** A view of the company that reads nothing: every read through it is refused by name. */
const aViewOfNothing = <H>(): CompanyView<H> =>
  companyViewFor(
    serviceSource(notRead('the service'), COMPANY),
    aViewDoors(notRead('who holds the account')),
    noHeldRead
  );

/** A view of the company answering with `over` in place of its own members, over a view that reads nothing. */
export const aViewServing = <H>(over: Partial<CompanyView<H>>): CompanyView<H> =>
  new Proxy(aViewOfNothing<H>(), {
    get: (view, name) => (name in over ? Reflect.get(over, name) : Reflect.get(view, name))
  });

/** What anchoring asks of a device, answering with `over` and refusing every other door by name. */
export const anchorDoorsServing = (over: Partial<AnchorDoors> = {}): AnchorDoors => ({
  accountId: COMPANY,
  material: { signingSecret: '01'.repeat(32), blinding: '02'.repeat(32) },
  manifest: { newest: notRead('the manifest'), enter: notRead('the manifest') },
  tree: NO_TREE,
  directory: notRead('the directory'),
  directoryFilings: notRead("the directory's filings"),
  onChain: notRead('the anchors on the chain'),
  service: {
    callState: notRead('the call state'),
    sealedProposals: notRead('the proposals'),
    foundingRecords: notRead('the founding records')
  },
  builder: { anchorHeads: notRead('the heads'), anchor: notRead('an anchor'), anchorTag: notRead("an anchor's tag") },
  handOver: { path: 'chain', toChain: notRead('a proven send') },
  view: viewHeldOver(() => aViewServing({})),
  ...over
});

/** What a request to the service in memory carries, as far as the service reads it. */
interface RequestBody {
  readonly entries?: readonly { readonly kind: string; readonly id: string; readonly version: number }[];
  readonly version?: number;
  readonly records?: readonly { readonly kind: string; readonly id: string }[];
  readonly people?: readonly string[];
  readonly vendors?: readonly string[];
}

/** A service in memory: the directory (`filings` when given), the newest version entered of each record, and every call made. */
export const aService = (filings?: readonly unknown[]) => {
  const state = {
    directory: 2,
    newest: new Map<string, number>(),
    refuseWrites: false,
    dropAnswers: false,
    people: [] as unknown[]
  };
  const calls: { readonly path: string; readonly method: string; readonly body: unknown }[] = [];
  const call: ServiceCall = async (path, init) => {
    const method = init?.method ?? 'GET';
    const body: RequestBody | undefined = init?.body === undefined ? undefined : JSON.parse(String(init.body));
    calls.push({ path, method, body });
    const p = path.split('?')[0]!;
    const records = body?.records ?? [];
    if (method !== 'GET' && !init?.read) {
      if (state.refuseWrites) throw new Error('refused');
      if (p.endsWith('/manifest/entries') || p.endsWith('/tree/headers'))
        for (const e of body?.entries ?? [])
          state.newest.set(`${e.kind}:${e.id}`, Math.max(e.version, state.newest.get(`${e.kind}:${e.id}`) ?? 0));
      if (p.includes('/directory/') && body?.version !== undefined) state.directory = body.version;
      if (state.dropAnswers) throw new Error('the connection dropped');
      return { ok: true };
    }
    if (p.endsWith('/directory'))
      return {
        filings: filings ?? Array.from({ length: state.directory }, (_, i) => ({ company: COMPANY, version: i + 1 }))
      };
    if (p.endsWith('/manifest/newest'))
      return { versions: records.map((r) => state.newest.get(`${r.kind}:${r.id}`) ?? 0) };
    if (p.endsWith('/records/read') && !p.endsWith('/vault-records/read'))
      return { records: records.map((r) => ({ kind: r.kind, id: r.id, filed: null })) };
    if (p.endsWith('/vault-records/read')) return { records: records.map(() => ({ filed: null })) };
    if (p.endsWith('/handovers'))
      return {
        handovers:
          body?.people === undefined
            ? (body?.vendors ?? []).map((v) => ({ inbox: v === 'v-invited' ? 'sealed' : null }))
            : body.people.map(() => null)
      };
    if (p.endsWith('/proposals')) return { proposals: [] };
    if (p.endsWith('/people')) return { people: state.people };
    if (p.endsWith('/tree/pending')) return { entries: [] };
    return {};
  };
  return {
    state,
    calls,
    call,
    readsOf: (end: string) => calls.filter((c) => c.path.split('?')[0]!.endsWith(end)).length
  };
};

/** Who holds the company, as the chain answers it here. */
export interface Holders {
  seats: string[];
  approvals: number;
  adoptedVaults: string[];
  threshold: number;
  committee: { tag: string; value: string }[];
  vaultThresholds: { vault: string; threshold: number }[];
  policyBar: number | null;
}
export const seated = (...seats: string[]): Holders => ({
  seats,
  approvals: 1,
  adoptedVaults: ['v1'],
  threshold: 1,
  committee: [],
  vaultThresholds: [],
  policyBar: null
});

export const holdersOf = (h: Holders) => aViewDoors(async () => h);

let readOfNothing: Promise<ReadHere> | undefined;
/** What a read of a founded company's records gives when nothing is filed, with its records as `over` gives them instead. */
export const aReadHere = async (over: Partial<RecordsHeldHere> = {}): Promise<ReadHere> => {
  readOfNothing ??= aOneSeatDirectory(COMPANY, 'person', 'aa'.repeat(32)).then(({ records, ...here }) => ({
    landed: [],
    now: NOTHING_LANDED,
    here,
    records,
    pending: new Set<Hex>()
  }));
  const base = await readOfNothing;
  return { ...base, records: { ...base.records, ...over } };
};

/** One version of a record as a read holds it, every other field a placeholder. */
export const heldAt = (version: number): HeldVersion => ({
  version,
  digest: '00'.repeat(32),
  filedBy: '00'.repeat(32),
  batch: 0,
  dirVersion: 0
});

export const NO_HELD: HeldReader = () => aReadHere();

export const aView = (held: HeldReader = NO_HELD, filer?: string) => {
  const service = aService();
  const chain = seated('a', 'b');
  const view: CompanyView<Holders> = companyViewFor(
    serviceSource(service.call, COMPANY),
    { ...holdersOf(chain), ...(filer === undefined ? {} : { filer: () => filer }) },
    held
  );
  return { service, chain, view };
};

/** What moved, as a refusal that the company changed meanwhile names it; throws when the refusal is another. */
export const movedBy = (refusal: unknown): readonly string[] => {
  if (!(refusal instanceof CompanyChangedMeanwhile))
    throw new Error('this write was not refused as a change of the company');
  return refusal.moved;
};

/** A batch's header with every field a placeholder: what a re-filing is handed when the service in memory reads none of it. */
export const A_HEADER: TreeHeader = {
  company: COMPANY,
  kind: 'anchor',
  tag: '00'.repeat(32),
  seq: 0,
  previous: '00'.repeat(32),
  previousRoot: '00'.repeat(32),
  root: '00'.repeat(32),
  dirVersion: 0,
  changes: [],
  proof: { siblings: [] },
  held: { approvals: 1, signerRoot: '00'.repeat(32), signers: [] },
  at: '2026-01-01T00:00:00.000Z',
  anchoredBy: { publicKey: '00'.repeat(32), signature: '00'.repeat(64) }
};

/** A filing of the company's directory at `version`, its change a placeholder: what the service in memory is handed to enter. */
export const aDirectoryFiling = (version: number): DirectoryFiling => ({
  company: COMPANY,
  version,
  change: { kind: 'retire', seat: 'aa'.repeat(32), threshold: 1 }
});

/** A company record's entry at `version`, filed by a seat no test names. */
export const anEntry = (id: string, version: number): ManifestEntry => ({
  store: 'company',
  kind: 'person',
  id,
  version,
  digest: '0x00',
  filedBy: { publicKey: 'cc'.repeat(32), signature: '00' }
});
