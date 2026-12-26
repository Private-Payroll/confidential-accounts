/* A seat's device anchoring Acme's records on the test's chain, shared by the tests of anchoring from a device: its doors,
   what the chain was sent, and what a device holds. */
import type { Hex } from 'vaults-core/core/crypto.js';
import type { RecordsAsked, RecordsHeld } from 'vaults-core/midnight/records-held.js';
import { type TreeService } from 'vaults-web-shared/record-entered-here.js';
import { type AnchorDoors } from 'vaults-web-shared/records-anchored-here.js';
import { recordsHeldHere } from 'vaults-web-shared/records-held-here.js';
import { manifestServiceOf, serviceSource, treeServiceOf } from 'vaults-web-shared/records-source.js';
import { type AnchorDoorsBare } from 'vaults-web-shared/testing/anchor-doors-through-a-view.js';
import { anchorFunctions, anchorSentInATest } from 'vaults-web-shared/testing/record-tree-double.js';
import { theWalletSends } from 'vaults-web-shared/testing/the-persons-wallet-sends.js';
import { foundingRecordsOver } from 'vaults-web-shared/testing/writes-over-a-send.js';

import { anchorCallOf } from '../testing/an-anchor-call-as-a-test-chain-reads-it.js';
import {
  acmeChain,
  acmeDirectoryWithItsFold,
  ADDRESS,
  apiAs,
  CO,
  readCompany,
  type Seat
} from './a-company-of-two-seats.test-support.js';

/* The chain, as every device here reads it: Acme's anchor on the test's chain, and what happened to it, in order. */
export const head = (): Hex => acmeChain.head();
export const log: string[] = [];
/** Run once when a device sends its anchor, before the chain applies it: what another device does meanwhile. */
let meanwhile: (() => Promise<void>) | null = null;
/** While set, a send fails before it reaches the chain. */
let sendFails: string | Error | null = null;

/** The anchor builder every device here uses: the record tree's own functions, sending on the test's chain. */
export const builder: AnchorDoors['builder'] = {
  ...anchorFunctions,
  anchor: anchorSentInATest
};
/** `s`'s device's doors to Acme's records, over the service as `s` (or `tree`), logging each batch kept and each send. */
export const doorsOf = (
  s: Seat,
  tree: TreeService = treeServiceOf(serviceSource(apiAs(s.person), CO))
): AnchorDoorsBare => ({
  accountId: CO,
  material: {
    signingSecret: s.signingSecret as Hex,
    blinding: '22'.repeat(32) as Hex,
    scope: '33'.repeat(32) as Hex
  },
  manifest: manifestServiceOf(serviceSource(apiAs(s.person), CO)),
  tree: {
    ...tree,
    fileHeader: async (company, header) => {
      log.push(`${s.person} kept a batch`);
      await tree.fileHeader(company, header);
    }
  },
  directory: () => acmeDirectoryWithItsFold(),
  directoryFilings: async () => await readCompany((reads) => reads.directoryFilingsOf()),
  onChain: acmeChain.onChain,
  service: {
    callState: async () => ({ account: ADDRESS, accountState: head(), parameters: '', blockHash: 'b' }),
    sealedProposals: async (company) => await readCompany((reads) => reads.listProposals(), company),
    foundingRecords: foundingRecordsOver(apiAs(s.person), CO)
  },
  handOver: theWalletSends(async (tx) => {
    const { previous, batch, held, tag } = anchorCallOf(tx);
    log.push(`${s.person} sent`);
    const before = meanwhile;
    meanwhile = null;
    await before?.();
    if (sendFails !== null) throw typeof sendFails === 'string' ? new Error(sendFails) : sendFails;
    /* The account's compare-and-swap, as the chain applies it: a stale head refuses the whole call. */
    acmeChain.move(previous, batch, held, tag);
    log.push(`${s.person} anchored`);
  }),
  builder
});
/** Has `then` run once when the next anchor is sent, before the chain applies it: what another device does meanwhile. */
export const onTheNextSend = (then: (() => Promise<void>) | null): void => {
  meanwhile = then;
};
/** Fails every send with `why` before it reaches the chain, until called with null. */
export const sendsFail = (why: string | Error | null): void => {
  sendFails = why;
};
/** Every kind of record these cases file, asked whole: what a read here holds. */
const ALL: RecordsAsked = {
  kinds: [
    ...(['policy', 'proposal', 'roster', 'state', 'person'] as const).map((kind) => ({
      store: 'company' as const,
      kind
    })),
    { store: 'proposal', kind: 'proposal' },
    { store: 'directory', kind: 'directory' }
  ]
};
/** What a device holds now of the company's records. */
export const heldNow = async (d: AnchorDoorsBare, asked: RecordsAsked = ALL) =>
  (await recordsHeldHere(d, asked)).records;
/** The newest version a read holds of a record, with the digest it holds it at. */
export const newestOf = (f: RecordsHeld, key: string) => {
  const v = f.history.get(key)?.at(-1);
  return v === undefined ? undefined : { version: v.version, digest: v.digest };
};
