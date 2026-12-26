/**
 * The company's writes, lists and records, and a code's acceptance, for a test that sends to the service's routes in
 * memory by its own send.
 */
import { FOUNDING_KEY_EPOCH, stateRecordId } from 'vaults-core/core/founding-state.js';
import { ROSTER_ID } from 'vaults-core/core/roster-record.js';
import type { SealedCompanyRecord } from 'vaults-core/midnight/sealed-record-wire.js';
import { companyViewFor, type ViewHeld, viewHeldOver } from 'vaults-web-shared/company-view.js';
import type { HoldersStanding } from 'vaults-web-shared/company-view-probe.js';
import type { CodeAsks } from 'vaults-web-shared/invitation-by-code.js';
import type { InvitationSend } from 'vaults-web-shared/invitation-refusals.js';
import type { ListsView } from 'vaults-web-shared/people-read-here.js';
import type { Filed, ManifestService, RecordsEntered } from 'vaults-web-shared/record-entered-here.js';
import { type CompanyWrites, type ServiceCall, serviceSource } from 'vaults-web-shared/records-source.js';
import { firstOf } from 'vaults-web-shared/roster-through-the-view.js';
import { readsJoinedIn, type ThroughTheView } from 'vaults-web-shared/sealed-store-reach.js';
import { invitationSource, serviceCallOf } from 'vaults-web-shared/service-asks.js';
import { treeKeptInMemory } from 'vaults-web-shared/tree-kept-here.js';
import type { VaultService } from 'vaults-web-shared/vault-service.js';
import { vaultServiceThrough } from 'vaults-web-shared/vault-service-through-the-view.js';

import { enteredHere } from './records-entered.js';
import { readRoutesOverSend, type RoutesKept } from './service-routes-in-memory.js';

/** The routes a test's stand-in service leaves to the routes in memory: the company has filed nothing and entered no record. */
export const NOTHING_FILED: RoutesKept = Object.freeze({ directory: 'empty', newest: 'none-entered' });

/** Who holds the company, as a test that does not move it reads it: the same at every check. */
const HELD_STILL: HoldersStanding = Object.freeze({
  seats: [],
  approvals: 1,
  adoptedVaults: [],
  threshold: 1,
  committee: [],
  vaultThresholds: [],
  policyBar: null
});

/** Who holds the company, held still, with the vaults at `addresses` adopted by its account: for a test that sends into a vault. */
export const holdersAdopting =
  (...addresses: readonly string[]) =>
  async (): Promise<HoldersStanding> => ({ ...HELD_STILL, adoptedVaults: addresses });

const notStoodIn = (what: string) => async (): Promise<never> => {
  throw new Error(`this test's view of the company reads no ${what}`);
};

/**
 * A step's view of `company` over `call`, as a device opens it, each write checked just before it is sent; the
 * company's standing on the chain is held still unless `holders` says otherwise.
 */
export const viewOver = (
  call: ServiceCall,
  company: string,
  holders: () => Promise<HoldersStanding> = async () => HELD_STILL
): ViewHeld<HoldersStanding> =>
  viewHeldOver((from) =>
    companyViewFor(
      serviceSource(call, company),
      {
        holders,
        onChain: notStoodIn('anchors'),
        builder: { anchorHeads: notStoodIn('heads') },
        kept: () => treeKeptInMemory()
      },
      notStoodIn('held records'),
      from
    )
  );

/** `viewOver`, opened anew for each use, for a device whose other doors write through views of their own. */
export const viewOpenedEachTime = (
  call: ServiceCall,
  company: string,
  holders?: () => Promise<HoldersStanding>
): ViewHeld<HoldersStanding> =>
  Object.freeze({
    current: () => viewOver(call, company, holders).current(),
    again: () => viewOver(call, company, holders).current()
  });

/**
 * The company's writes made over `send`, each through a view opened anew that checks the company has not moved before
 * the write is sent; `kept` gives the read routes a stand-in `send` does not answer (`readRoutesOverSend`).
 */
export const writesOver =
  (send: InvitationSend, kept?: RoutesKept): CompanyWrites =>
  async (company, w) => {
    const reached = kept === undefined ? send : readRoutesOverSend(send, kept);
    const [answer] = await viewOpenedEachTime(serviceCallOf(reached), company).current().write([w]);
    return answer;
  };

/** A code's person added over `send`: the company's writes, and the invitation's own acceptance asked by its route. */
export const codeAsksOver = (send: InvitationSend): CodeAsks => ({
  writes: writesOver(send),
  invitations: invitationSource((method, path, body) => send(path, { method, ...(body === undefined ? {} : { body }) }))
});

/**
 * The company's lists, records and hand-overs read over `send` through its source, not a view: the service tests
 * check what the routes serve, while the product reads every list through the view.
 */
export const listsOver = (send: InvitationSend, company: string): ListsView =>
  serviceSource(serviceCallOf(send), company);

/** The first state and roster `company` was founded with, read through its source as an anchor reads them before it has a view. */
export const foundingRecordsOver =
  (call: ServiceCall, company: string) =>
  async (): Promise<{ readonly state: SealedCompanyRecord | null; readonly roster: SealedCompanyRecord | null }> => {
    const state = stateRecordId(FOUNDING_KEY_EPOCH);
    const [s, r] = await serviceSource(call, company).records([
      { kind: 'state', id: state, every: true },
      { kind: 'roster', id: ROSTER_ID, every: true }
    ]);
    return { state: firstOf(s, company, 'state', state), roster: firstOf(r, company, 'roster', ROSTER_ID) };
  };

/** Whether a request logged as `METHOD path [body]` only reads the company: a GET, or a POST to one of its read routes. */
export const onlyReads = (logged: string): boolean =>
  /^(GET |POST \/api\/accounts\/[^/ ]+\/(records\/read|vault-records\/read|handovers|manifest\/newest)( |$))/u.test(
    logged
  );

/** The company's vault routes over `call`, as a device takes them; a send goes only into a vault `holders` shows adopted. */
export const vaultServiceOver = (
  call: ServiceCall,
  company: string,
  holders?: () => Promise<HoldersStanding>
): VaultService => vaultServiceThrough(viewOver(call, company, holders));

const reachThrough = (held: ViewHeld<HoldersStanding>, manifest: ManifestService | undefined): ThroughTheView => {
  const reach = readsJoinedIn(held);
  return manifest === undefined ? reach : Object.freeze({ ...reach, manifest });
};

/** A store's reach over a test's `send`: reads joined and filings written through the company's view, entered through `manifest` when given. */
export const storeReachOver = (send: InvitationSend, company: string, manifest?: ManifestService): ThroughTheView =>
  reachThrough(viewOver(serviceCallOf(send), company), manifest);

/** `storeReachOver`, with a view opened anew for each read and filing, for stores that live across steps of one device. */
export const storeReachOpenedEachTime = (
  send: InvitationSend,
  company: string,
  manifest?: ManifestService
): ThroughTheView => reachThrough(viewOpenedEachTime(serviceCallOf(send), company), manifest);

/** A manifest that enters each entry through `entered`, as the body its seat signed, and says no record was entered before. */
export const manifestInto = (entered: Pick<RecordsEntered, 'enter'>): ManifestService => ({
  newest: async (_company, names) => names.map(() => 0),
  enter: async (_company, entries) => entered.enter(entries.map(({ filedBy: _signed, ...body }) => body))
});

/** A manifest that keeps every entry entered through it, as the body each seat signed (`filed`). */
export const manifestKept = (): { readonly filed: Filed[][]; readonly manifest: ManifestService } => {
  const kept = enteredHere();
  return { filed: kept.filed, manifest: manifestInto(kept) };
};
