/** The private deposits filed for a vault, checked against the chain and the vault's record: read from the company's own
 * deposit journal, whichever signer's wallet filed them. It files, builds and sends nothing. */
import type { Hex } from 'vaults-core/core/crypto.js';
import { openPool, sealedCoin, SealedNotePool } from 'vaults-core/midnight/vault-pool.js';

import { journalledDepositLandsBy } from './private-deposit-in-flight.js';
import { depositAsTheChainShows, type VaultRecordOpened } from './private-deposit-judged.js';
import type { DepositSettlingDoors } from './private-deposit-settled.js';
import type { VaultChainView } from './vault-doors.js';
import { creatingTransactionOfOutput, notesAtABlockHere, timeShown } from './vault-step-reads.js';

/** What a check reads: nothing kept on this device, which only the wallet holds. */
export type DepositCheckDoors = Omit<DepositSettlingDoors, 'inFlight' | 'kept'>;

/** What checking a vault's deposits found, each part said on the screen. */
export interface DepositsChecked {
  /**
   * Where the newest deposit filed stands: recorded, in the vault, spent since, on its way until `until`, never to
   * arrive, or in the vault with no record yet. `none` when this signer can open none that was filed.
   */
  readonly deposit:
    | {
        readonly state:
          | 'none'
          | 'already-recorded'
          | 'landed-owed-its-record'
          | 'landed-and-since-spent'
          | 'journalled-never-landed'
          | 'journalled-not-recorded';
      }
    | { readonly state: 'journalled-not-seen'; readonly until: number };
  /** Every other deposit filed that can still land and is not in the vault's record, oldest first. */
  readonly alsoJournalled: readonly JournalledDeposit[];
  /** Notes in the vault's record whose creating transaction the chain cannot say yet. */
  readonly unnamed: number;
  /** Notes the chain can name and that are left for a signer's wallet to name. */
  readonly toName: number;
  /** The deposit the check judged; absent when it found none to judge. */
  readonly checked?: DepositChecked;
}

/** One more deposit the vault's deposit journal names, as the check found it, and the coin it carries. */
export interface JournalledDeposit {
  readonly state: 'journalled-not-seen' | 'landed-owed-its-record' | 'journalled-not-recorded';
  /** When it can no longer land. */
  readonly until: number;
  readonly checked?: DepositChecked;
}

/** A deposit a check judged: its private token and value in the token's smallest units. */
interface DepositChecked {
  readonly token: string;
  readonly value: bigint;
}

/** A coin's value as the wire carries it, a whole number in decimal, or null when it is not one. */
const valueOnTheWire = (value: unknown): bigint | null =>
  typeof value === 'string' && /^(?:0|[1-9][0-9]{0,38})$/u.test(value)
    ? BigInt(value)
    : typeof value === 'bigint' && value >= 0n
      ? value
      : null;

/** The deposit a check judged, from its coin, or nothing when the coin carries no token or no whole value. */
const checkedOf = (
  coin: { readonly token?: unknown; readonly value?: unknown } | null
): { checked?: DepositChecked } => {
  const value = coin === null ? null : valueOnTheWire(coin.value);
  return coin === null || typeof coin.token !== 'string' || value === null
    ? {}
    : { checked: { token: coin.token, value } };
};

/** The vault as this device reads it for a check, with the time of the block it is read at: that time, never this device's
 * clock, says a deposit can no longer land. A vault the chain does not show has nothing to check. */
async function theVaultForACheck(
  doors: DepositCheckDoors,
  vault: Hex
): Promise<VaultChainView & { readonly blockTime: number }> {
  const view = await notesAtABlockHere(doors, vault);
  if (!view.onChain)
    throw new Error(view.why ?? 'the chain does not show this vault, so there is nothing to check yet.');
  if (view.blockTime === undefined)
    throw new Error("the chain's own time could not be read, so nothing was checked. Try again in a minute.");
  return { ...view, blockTime: view.blockTime };
}

/** Where a deposit filed stands, by what the chain and the vault's record show of its coin; one unseen is past its end. */
const STANDS = {
  recorded: 'already-recorded',
  held: 'landed-owed-its-record',
  spent: 'landed-and-since-spent',
  'made-unnamed': 'journalled-not-recorded',
  unseen: 'journalled-never-landed'
} as const;

/** A deposit journal line as a check reads it: the coin it names by the sealed coin reader, when it was filed, and
 * whether its own device ended it. */
const journalLineOf = (line: unknown) => {
  const coin = sealedCoin.safeParse(line);
  const fields = typeof line === 'object' && line !== null ? line : {};
  return {
    coin: coin.success ? { nonce: coin.data.nonce, token: coin.data.token, value: String(coin.data.value) } : null,
    attemptedAt: 'attemptedAt' in fields ? fields.attemptedAt : undefined,
    ended: 'ended' in fields && fields.ended === true
  };
};

/** The vault's record as this check opens it, to read alone: with the key made from the company key the wallet released. */
const recordToCheck = (doors: DepositCheckDoors): VaultRecordOpened => {
  const { signerId, wrappingSecret } = doors.me;
  return {
    pool: new SealedNotePool(doors.records('pool'), { signerId, wrappingSecret }, doors.signers),
    namedIn: (sealed) => openPool(sealed, signerId, wrappingSecret, { record: 'pool' }).notes
  };
};

/**
 * Judges the deposits named in the vault's deposit journal against the chain and the vault's record: the newest line
 * not ended, and every other that can still land. Gives none when this signer cannot open the journal.
 */
async function journalledForARead(
  doors: DepositCheckDoors,
  vault: Hex,
  view: VaultChainView & { readonly blockTime: number }
): Promise<Pick<DepositsChecked, 'deposit' | 'checked' | 'alsoJournalled'>> {
  const none = { deposit: { state: 'none' as const }, alsoJournalled: [] };
  const rec = await doors.records('deposit-journal').get(vault);
  if (rec === null) return none;
  let filed: readonly unknown[];
  try {
    filed = openPool(rec, doors.me.signerId, doors.me.wrappingSecret, { record: 'deposit-journal' }).notes;
  } catch {
    /* A journal sealed before this signer joined names nothing it can read. */
    return none;
  }
  /* A line its own device marked ended was never handed over to be sent: it cannot land, and is not read as on its way. */
  const lines = filed.map(journalLineOf).filter((l) => !l.ended);
  const now = view.blockTime;
  const record = recordToCheck(doors);
  const last = lines[lines.length - 1];
  const newest = last?.coin ?? null;
  let judged: Pick<DepositsChecked, 'deposit' | 'checked'> = { deposit: none.deposit };
  if (newest !== null) {
    const until = journalledDepositLandsBy(last?.attemptedAt);
    const { is } = await depositAsTheChainShows(doors, vault, newest, view, record);
    const deposit: DepositsChecked['deposit'] =
      is === 'unseen' && now < until ? { state: 'journalled-not-seen', until } : { state: STANDS[is] };
    judged = { deposit, ...checkedOf(newest) };
  }
  const also: JournalledDeposit[] = [];
  const seen = new Set<string>(newest === null ? [] : [newest.nonce.toLowerCase()]);
  for (const line of lines.slice(0, -1)) {
    const { coin } = line;
    const until = journalledDepositLandsBy(line.attemptedAt);
    if (coin === null || !(now < until) || seen.has(coin.nonce.toLowerCase())) continue;
    seen.add(coin.nonce.toLowerCase());
    const { is } = await depositAsTheChainShows(doors, vault, coin, view, record);
    if (is === 'recorded' || is === 'spent') continue;
    const state = is === 'unseen' ? 'journalled-not-seen' : STANDS[is];
    also.push({ state, until, ...checkedOf(coin) });
  }
  return { ...judged, alsoJournalled: also };
}

/**
 * The notes in the vault's record that do not name the transaction that made them, in two groups: those the chain can
 * name now, which a signer's wallet then files, and those it cannot name yet.
 */
async function notesNotNamed(
  doors: DepositCheckDoors,
  vault: Hex
): Promise<Pick<DepositsChecked, 'unnamed' | 'toName'>> {
  let unnamed = 0;
  let toName = 0;
  for (const n of (await recordToCheck(doors).pool.load(vault)).notes.filter((x) => x.createdIn === undefined)) {
    const { output } = await doors.builder.commitments({
      vault,
      coin: { nonce: n.nonce, token: n.token, value: n.value.toString() }
    });
    if ((await creatingTransactionOfOutput(doors, vault, output)).state === 'found') toName += 1;
    else unnamed += 1;
  }
  return { unnamed, toName };
}

/** The deposits filed for one vault, judged against the chain, and the vault's amounts that cannot be paid out yet. */
export async function checkTheDepositsFiled(doors: DepositCheckDoors, vault: Hex): Promise<DepositsChecked> {
  const view = await theVaultForACheck(doors, vault);
  return { ...(await journalledForARead(doors, vault, view)), ...(await notesNotNamed(doors, vault)) };
}

/** What a check found, in the words the vault screen shows. */
export const sayWhatTheCheckFound = (found: DepositsChecked): string =>
  [...depositSaid(found), ...notesSaid(found)].join(' ');

/** What a check found of the deposits filed, a sentence each. */
function depositSaid(found: DepositsChecked): string[] {
  const said: string[] = [];
  const d = found.deposit;
  if (d.state === 'none') said.push('No private deposit filed for this vault is waiting to be seen.');
  if (d.state === 'already-recorded') said.push("The newest deposit filed for this vault is in the vault's record.");
  if (d.state === 'journalled-not-seen') {
    said.push(
      `The newest deposit filed for this vault has not reached the vault yet. If it was sent, it can still arrive ` +
        `until ${timeShown(d.until)}. If it has not arrived by then, it never will and no money moved. Do ` +
        'not put the same money in again.'
    );
  }
  if (d.state === 'journalled-never-landed') {
    said.push(
      'The newest deposit filed for this vault never reached the vault, and now it never will. No money moved.'
    );
  }
  if (d.state === 'journalled-not-recorded') {
    said.push(
      'The newest deposit filed for this vault is in the vault, and not yet in its record. Check again in a minute. ' +
        'Do not put the same money in again.'
    );
  }
  if (d.state === 'landed-and-since-spent') {
    said.push('The deposit reached the vault, and the vault has since paid it out or combined it.');
  }
  if (d.state === 'landed-owed-its-record') {
    said.push(
      "The deposit is in the vault, and not yet in its record. The vault's deposit journal names it, so it is not " +
        'lost; a check here files nothing. Do not put the same money in again.'
    );
  }
  for (const e of found.alsoJournalled) {
    said.push(
      e.state === 'journalled-not-seen'
        ? `An earlier deposit filed for this vault has not reached the vault yet. If it was sent, it can still arrive until ` +
            `${timeShown(e.until)}. If it has not arrived by then, it never will and no money moved.`
        : 'An earlier deposit filed for this vault is in the vault, and not yet in its record. It is not lost. Do not put ' +
            'the same money in again.'
    );
  }
  return said;
}

/** What a check found of the vault's amounts, a sentence each: those now usable, those owed a filing and those not yet named. */
function notesSaid(found: DepositsChecked): string[] {
  const said: string[] = [];
  if (found.toName > 0) {
    said.push(
      found.toName === 1
        ? "One amount in the vault can be used for payments once a signer's wallet next files this vault's records."
        : `${found.toName} amounts in the vault can be used for payments once a signer's wallet next files this vault's records.`
    );
  }
  if (found.unnamed > 0) {
    said.push(
      found.unnamed === 1
        ? 'One amount in the vault still cannot be used for a payment, because the chain cannot yet say which transfer ' +
            'brought it in. Check again later.'
        : `${found.unnamed} amounts in the vault still cannot be used for a payment, because the chain cannot yet say which ` +
            'transfers brought them in. Check again later.'
    );
  }
  return said;
}
