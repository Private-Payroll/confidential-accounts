/** A write through a view: the check before it, the send, and every kept answer the write makes stale. */
import { recordKeyOf } from 'vaults-core/midnight/record-manifest.js';

import {
  CompanyChangedMeanwhile,
  ENDED_BY_ANOTHER_SIGNER,
  enteredBy,
  FACT_KEY,
  GRANTS_NAME,
  type HoldersStanding,
  probe
} from './company-view-probe.js';
import { countedSource, endOn, live, started, type ViewState } from './company-view-state.js';
import type { RecordSource, RecordWrite } from './records-source.js';

/** Why a view ends when its own side sent to the chain: what it read is stale until the company is read again. */
export const THE_STEP_SENT = 'the step sent to the chain, so the company is read again before it is used';

/** What a proposal's filing or step can change: its lists, and, when it sends a call, the chain and what is believed from it. */
const proposalMoved = (k: string): boolean =>
  k === 'list:proposals' ||
  k === 'list:runs' ||
  k === 'account' ||
  k === 'onChain' ||
  k === 'held' ||
  k === 'callState' ||
  k === 'authority' ||
  k === 'committee-change' ||
  k.startsWith('roles:') ||
  k.startsWith('standing:') ||
  k.startsWith('layer:') ||
  k.startsWith('pending:') ||
  k.startsWith('proofs:') ||
  k.startsWith('headers:');

/**
 * A layer built from the chain's answers alone (`chain-read:`): only a proposal's write or a call sent to the chain
 * (`proposalMoved`, `chainMoved`) makes it stale, besides the view's `heldAgain` and its end.
 */
export const chainReadLayer = (k: string): boolean => k.startsWith('layer:chain-read:');

/** A layer built on what the service holds, which a write to the service's records can make stale. */
const recordsLayer = (k: string): boolean => k.startsWith('layer:') && !chainReadLayer(k);

/** What a call sent to the chain can change: the chain's own answers, and everything proven or built on them. */
const chainMoved = (k: string): boolean =>
  k === 'onChain' ||
  k === 'held' ||
  k === 'callState' ||
  k === 'authority' ||
  k === 'committee-change' ||
  k.startsWith('roles:') ||
  k.startsWith('standing:') ||
  k.startsWith('vault:') ||
  k.startsWith('layer:') ||
  k.startsWith('pending:') ||
  k.startsWith('proofs:') ||
  k.startsWith('headers:');

/** What each write can change, as the kept answers it makes stale. */
export const STALE_AFTER: Readonly<Record<RecordWrite['to'], (k: string) => boolean>> = Object.freeze({
  record: () => false,
  'vault-record': () => false,
  roster: (k: string) => k === 'account' || k === 'list:vault-key-offers' || recordsLayer(k),
  'vault-keys': (k: string) => k === 'account' || k === 'list:vault-key-offers' || recordsLayer(k),
  admission: (k: string) => k === 'account' || k === 'list:vault-key-offers' || recordsLayer(k),
  readers: (k: string) => k === 'account' || recordsLayer(k),
  'proposal-filed': (k: string) => proposalMoved(k),
  proposal: (k: string) => proposalMoved(k),
  carried: (k: string) => proposalMoved(k),
  invitation: (k: string) => k === 'list:invites' || k === 'list:people',
  'signer-withdrawn': (k: string) => k === 'account' || k === 'list:invites' || recordsLayer(k),
  person: (k: string) => k === 'list:people',
  'vendor-admitted': () => false,
  'self-payee': (k: string) => k === 'list:people',
  run: (k: string) => k === 'list:runs',
  entries: (k: string) =>
    k === 'filings' ||
    k === 'held' ||
    recordsLayer(k) ||
    k.startsWith('pending:') ||
    k.startsWith('proofs:') ||
    k.startsWith('headers:'),
  header: (k: string) =>
    k === 'filings' ||
    k === 'held' ||
    recordsLayer(k) ||
    k.startsWith('pending:') ||
    k.startsWith('proofs:') ||
    k.startsWith('headers:'),
  'vault-made': (k: string) => k === 'list:vaults',
  /* Signatures given on a change of the committee: the change owed, who holds the account as the service reads it, and the chain's answers are read again. */
  'committee-change': (k: string) => k === 'committee-change' || k === 'authority' || chainMoved(k),
  directory: (k: string) =>
    k === 'filings' ||
    k === 'held' ||
    recordsLayer(k) ||
    k.startsWith('pending:') ||
    k.startsWith('proofs:') ||
    k.startsWith('headers:')
});

/** Forgets what one write can change: the answers `STALE_AFTER` names and the records it filed or entered. */
const forget = <H>(st: ViewState<H>, w: RecordWrite): void => {
  const stale = (k: string): boolean => STALE_AFTER[w.to](k) || (w.entering !== undefined && STALE_AFTER.entries(k));
  st.kept.drop(stale);
  st.base.forgetFacts(stale);
  if (stale('held')) st.heldAsked = '';
  if (w.to === 'record') {
    st.records.drop((k) => k.startsWith(`${w.kind}:${w.id}:`));
    st.newest.drop((k) => k === recordKeyOf({ store: 'company', kind: w.kind, id: w.id }));
    /* The read grants decide who the company's keys are sealed to: what was opened under the old grants is built again. */
    if (w.kind === GRANTS_NAME.kind) st.kept.drop(recordsLayer);
  }
  if (w.to === 'vault-record') {
    st.vaultRecords.drop((k) => k.startsWith(`${w.vault}:${w.record}:`));
    st.newest.drop((k) => k === recordKeyOf({ store: 'vault', kind: w.record, id: w.vault }));
  }
  if (w.to === 'roster' || w.to === 'admission') st.records.drop((k) => k.startsWith('roster:'));
  if (w.to === 'person' || w.to === 'vendor-admitted') {
    const kind = w.to === 'person' ? 'person' : 'vendor';
    st.records.drop((k) => k.startsWith(`${kind}:${w.id}:`));
    st.newest.drop((k) => k === recordKeyOf({ store: 'company', kind, id: w.id }));
  }
  /* An admission: the service lets the subject's handover go and the offer of their invitation with it. */
  if ((w.to === 'person' && w.act === 'admit') || w.to === 'vendor-admitted') {
    const handover = w.to === 'person' ? FACT_KEY.handover(w.id) : FACT_KEY.vendorHandover(w.id);
    (w.to === 'person' ? st.handovers : st.vendorHandovers).drop((k) => k === w.id);
    st.kept.drop((k) => k === FACT_KEY.invites);
    st.base.forgetFacts((k) => k === handover || k === FACT_KEY.invites);
  }
  for (const e of enteredBy(w)) st.newest.drop((k) => k === recordKeyOf(e));
};

/** The check before a write or a send; a change found, or the company not read again, ends the view. */
export const checked = async <H extends HoldersStanding>(st: ViewState<H>, through?: RecordSource): Promise<H> => {
  live(st);
  const source = through === undefined ? st.src : countedSource(through, st.tally);
  await started(st, source);
  try {
    return await probe(
      {
        source,
        holdersNow: () => st.door.freshHolders(),
        ...(st.doors.pause === undefined ? {} : { pause: st.doors.pause })
      },
      st.base
    );
  } catch (e) {
    if (e instanceof CompanyChangedMeanwhile) endOn(st, ENDED_BY_ANOTHER_SIGNER, 'changed');
    else endOn(st, 'the company could not be read again before a write', 'refused');
    throw e;
  }
};

/**
 * The check, then each write in order; a write refused or not known ends the view.
 */
export const written = async <H extends HoldersStanding>(
  st: ViewState<H>,
  batch: readonly RecordWrite[]
): Promise<readonly unknown[]> => {
  try {
    await checked(st);
  } catch (e) {
    /* The check stops before the first write: nothing of the batch was sent, whatever stopped it. */
    if (e !== null && typeof e === 'object') Object.assign(e, { nothingWasSent: true, thisSendNotSent: true });
    throw e;
  }
  const answers: unknown[] = [];
  for (const w of batch) {
    try {
      answers.push(await st.src.write(w));
    } catch (e) {
      endOn(st, 'a write was refused, or its outcome is not known', 'refused');
      /* Which write failed, so a watcher counts that one, and the answers of the writes before it, which landed. */
      if (e !== null && typeof e === 'object') Object.assign(e, { failedWrite: w, answered: [...answers] });
      throw e;
    }
    st.base.acknowledged(w, st.doors.filer?.() ?? null);
    forget(st, w);
  }
  return answers;
};

/**
 * A header filed again as a repair, sent without the check and never ending the view; only a filing the service answered
 * as kept is taken as this device's own, so another seat's change it might stand in front of still stops the next write.
 */
export const refiled = async <H>(st: ViewState<H>, w: RecordWrite): Promise<boolean> => {
  if (st.ended !== null) return false;
  let kept = true;
  try {
    await st.src.write(w);
  } catch {
    kept = false;
  }
  if (kept) st.base.acknowledged(w, st.doors.filer?.() ?? null);
  forget(st, w);
  return kept;
};
