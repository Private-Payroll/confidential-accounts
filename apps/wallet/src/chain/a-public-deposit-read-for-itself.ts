/** A public deposit, read for itself: what it asks for and what it owes, before this wallet pays anything. */
import type { LeavesTheWallet } from 'midnight-identity/profile/balance';

import { BalanceRefused, type UnboundTransactionLike } from './balance-for-page.js';
import { fieldOf } from './fields-read-off-unknown-values.js';

export const carriesDustActions = (tx: Pick<UnboundTransactionLike, 'intents'>): boolean => {
  for (const intent of tx.intents?.values() ?? []) {
    const d = intent.dustActions;
    if (
      d !== undefined &&
      d !== null &&
      ((d.spends?.length ?? 0) > 0 ||
        (d.registrations?.length ?? 0) > 0 ||
        !Array.isArray(d.spends) ||
        !Array.isArray(d.registrations))
    )
      return true;
  }
  return false;
};

const entryPointName = (e: unknown): string => (e instanceof Uint8Array ? new TextDecoder().decode(e) : String(e));

export const everyCallIsThePublicDeposit = (tx: UnboundTransactionLike): boolean => {
  let calls = 0;
  for (const intent of tx.intents?.values() ?? []) {
    for (const action of intent.actions ?? []) {
      if (entryPointName(fieldOf(action, 'entryPoint')) !== 'depositUnshielded') return false;
      calls += 1;
    }
  }
  return calls > 0;
};

const unreadable = (): BalanceRefused =>
  new BalanceRefused(
    "this wallet could not read what the page's public deposit asks for, so it will not pay for it. " +
      'Nothing has been paid.'
  );

const askedForMore = (): BalanceRefused =>
  new BalanceRefused('what the page sent asks for more than public money going into the vault. Nothing has been paid.');

/** What one transcript's effects ask for, added into `asks` by token; refuses any effect but public money going in. */
function addWhatTheEffectsAsk(effects: unknown, asks: Map<string, bigint>): void {
  for (const k of ['claimedNullifiers', 'claimedShieldedReceives', 'claimedShieldedSpends', 'claimedContractCalls']) {
    const claimed = fieldOf(effects, k);
    if (!Array.isArray(claimed)) throw unreadable();
    if (claimed.length !== 0) throw askedForMore();
  }
  for (const k of [
    'shieldedMints',
    'unshieldedMints',
    'unshieldedOutputs',
    'claimedUnshieldedSpends',
    'unshieldedInputs'
  ]) {
    const effect = fieldOf(effects, k);
    if (!(effect instanceof Map)) throw unreadable();
    if (k !== 'unshieldedInputs' && effect.size !== 0) throw askedForMore();
  }
  const inputs = fieldOf(effects, 'unshieldedInputs');
  if (!(inputs instanceof Map)) throw unreadable();
  const entries: [unknown, unknown][] = [...inputs];
  for (const [type, value] of entries) {
    if (fieldOf(type, 'tag') !== 'unshielded' || typeof value !== 'bigint') throw unreadable();
    const k = String(fieldOf(type, 'raw')).toLowerCase();
    asks.set(k, (asks.get(k) ?? 0n) + value);
  }
}

/** The public token amounts a call's declared effects ask for, by token. */
function whatTheCallAsks(call: unknown): Map<string, bigint> {
  const asks = new Map<string, bigint>();
  let transcripts = 0;
  for (const transcript of [fieldOf(call, 'guaranteedTranscript'), fieldOf(call, 'fallibleTranscript')]) {
    if (transcript === undefined || transcript === null) continue;
    transcripts += 1;
    const effects = fieldOf(transcript, 'effects');
    if (effects === undefined || effects === null) throw unreadable();
    addWhatTheEffectsAsk(effects, asks);
  }
  if (transcripts === 0) throw unreadable();
  return asks;
}

/** What the transaction owes, by public token; refuses any private money. */
function whatTheTransactionOwes(tx: UnboundTransactionLike): Map<string, bigint> {
  const owed = new Map<string, bigint>();
  for (const segment of [0, ...(tx.intents?.keys() ?? [])]) {
    for (const [t, imbalance] of tx.imbalances(segment)) {
      if (imbalance >= 0n || t.tag === 'dust') continue;
      if (t.tag !== 'unshielded') {
        throw new BalanceRefused(
          'what the page sent needs private money from this wallet as well, and a public deposit needs none. ' +
            'Nothing has been paid.'
        );
      }
      const k = String(t.raw).toLowerCase();
      owed.set(k, (owed.get(k) ?? 0n) - imbalance);
    }
  }
  return owed;
}

/**
 * Reads a public deposit for itself: one call asking, in its declared effects, for one public token and one amount
 * and nothing else, and owing exactly that and nothing private.
 */
export function readThePublicDeposit(tx: UnboundTransactionLike): { leaves: LeavesTheWallet[] } {
  /* Signing the public coins also authorises any DUST the page put there; the company's fee payer adds the fee later. */
  if (carriesDustActions(tx)) {
    throw new BalanceRefused(
      'what the page sent also spends or registers DUST, and a deposit into a vault does neither: the company ' +
        'pays the network fee after this wallet is done. Nothing has been paid.'
    );
  }
  const actions = [...(tx.intents?.values() ?? [])].flatMap((i) => [...(i.actions ?? [])]);
  if (actions.length !== 1) {
    throw new BalanceRefused(
      "what the page sent calls the vault's public deposit more than once, and a deposit is one call. " +
        'Nothing has been paid.'
    );
  }
  const asks = whatTheCallAsks(actions[0]);
  if (asks.size !== 1) {
    throw new BalanceRefused(
      'what the page sent asks for more than one public token, and a public deposit is one. Nothing has been paid.'
    );
  }
  const [token, amount] = [...asks.entries()][0]!;
  if (!(amount > 0n)) {
    throw new BalanceRefused(
      'what the page sent asks for nothing, so there is nothing to approve. Nothing has been paid.'
    );
  }
  const owed = whatTheTransactionOwes(tx);
  if (owed.size !== 1 || owed.get(token) !== amount) {
    throw new BalanceRefused(
      'what the page sent owes something other than what it puts into the vault, and this wallet pays only ' +
        'for what the vault receives. Nothing has been paid.'
    );
  }
  return { leaves: [{ token, amount: amount.toString(), kind: 'unshielded' }] };
}
