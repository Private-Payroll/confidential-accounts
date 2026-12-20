/** What an anchor reads and writes through: the step's one view of the company, so each write checks first that the
 * company has not changed and the view forgets what the write can change. */
import { FOUNDING_KEY_EPOCH, stateRecordId } from '../../../src/core/founding-state.js';
import { ROSTER_ID } from '../../../src/core/roster-record.js';
import type { RecordsAsked } from '../../../src/midnight/records-held.js';
import type { CompanyView } from './company-view.js';
import type { AnchorsOnChain } from './governed-call-builder.js';
import { governedCallServiceThrough, type GovernedView, proposalsServed } from './governed-call-through-the-view.js';
import type { AnchorDoors } from './records-anchored-here.js';
import type { ReadHere } from './records-as-anchored.js';
import { firstOf } from './roster-through-the-view.js';

/** The service's reads and the anchor's send, through the view: the proposals and founding records read, the send written. */
const serviceThrough = (view: CompanyView<unknown>, service: AnchorDoors['service']): AnchorDoors['service'] => ({
  ...service,
  sealedProposals: async () => proposalsServed(await view.list('proposals')),
  foundingRecords: async () => {
    const state = stateRecordId(FOUNDING_KEY_EPOCH);
    const [s, r] = await view.records([
      { kind: 'state', id: state, every: true },
      { kind: 'roster', id: ROSTER_ID, every: true }
    ]);
    return { state: firstOf(s, view.company, 'state', state), roster: firstOf(r, view.company, 'roster', ROSTER_ID) };
  },
  sendProven: async (_accountId, tx) => (await view.write([{ to: 'proven', tx }]))[0]
});

/** Refused: what each anchoring attempt reads and sends through its own view (`throughTheView`), never through this door. */
const throughEachAttempt = (what: string) => async (): Promise<never> => {
  throw new Error(
    `the anchor's ${what} goes through each attempt's own view of the company, so nothing was read or sent here`
  );
};

/** The anchor's service for a step that holds a view: the account's calls on the chain through it; the proposals, the
 * founding records and the send are each attempt's own view's (`throughTheView`), so here they refuse. */
export const anchorServiceThrough = (held: GovernedView): AnchorDoors['service'] => ({
  callState: governedCallServiceThrough(held).callState,
  sealedProposals: throughEachAttempt('read of the proposals'),
  foundingRecords: throughEachAttempt('read of its founding records'),
  sendProven: throughEachAttempt('send')
});

/** The doors one attempt reads and writes through: the step's current view's. */
export const throughTheView = (doors: AnchorDoors): AnchorDoors => {
  const view = doors.view.current();
  const { headers: _headers, checked: _checked, ...given } = doors;
  const { headers, checked } = view.stores;
  return {
    ...given,
    manifest: view.manifest,
    tree: view.tree,
    directory: () => view.directory(),
    directoryFilings: () => view.filings(),
    onChain: () => view.doors.onChain(),
    service: serviceThrough(view, doors.service),
    ...(headers === undefined ? {} : { headers }),
    ...(checked === undefined ? {} : { checked }),
    ...(doors.fileDirectory === undefined
      ? {}
      : {
          fileDirectory: async (filing) => {
            await view.write([{ to: 'directory', filing }]);
          }
        })
  };
};

/** The records as the head on chain holds them, for what an anchor asks, through the view: one held answer while
 * nothing was written, a fresh one after the view's own writes. */
export const heldHere = async (doors: AnchorDoors, asked: RecordsAsked): Promise<ReadHere> => {
  const view = doors.view.current();
  view.declare({
    ...(asked.records === undefined ? {} : { records: asked.records }),
    ...(asked.kinds === undefined ? {} : { kinds: asked.kinds }),
    ...(asked.everyPending === true ? { everyPending: true } : {})
  });
  await view.directory();
  return view.held(asked);
};

/**
 * The account's anchors read again now, never from a kept answer: what a send is watched by. Through the step's
 * current view, counted there.
 */
export const chainNowOf = (doors: AnchorDoors): (() => Promise<AnchorsOnChain>) => {
  const held = doors.view;
  return () => held.current().doors.onChainNow();
};

/**
 * After a race, or a send refused or of unknown outcome: the step's view is ended and a fresh one opened in its place,
 * and the account's anchors are read through the fresh one. The next attempt reads from it.
 */
export const chainAfterARace = (doors: AnchorDoors, why: string): Promise<AnchorsOnChain> => {
  return doors.view.again(why).doors.onChainNow();
};

/** After a swallowed refusal, or a race found before anything was sent: the step goes on from a fresh view. */
export const freshViewAfter = (doors: AnchorDoors, why: string): void => {
  doors.view.again(why);
};
