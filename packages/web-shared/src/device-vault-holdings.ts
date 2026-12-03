/* What a vault holds, read on a signer's device from the pool it opens against what the chain holds; public money from
 * the same read of the vault. Only the vault's address leaves this device: the notes, values and sums stay here. */
import type { LedgerForm } from '../../../src/core/assets.js';
import type { Hex } from '../../../src/core/crypto.js';
import type { FitAnswer, HoldingAnswer, PaymentAsked, VaultHoldings } from '../../../src/core/vault-holdings.js';
import { messageOf } from '../../../src/core/what-was-thrown.js';
import { poolAgainstChain } from '../../../src/midnight/pool-against-chain.js';
import type { PaymentsFitAnswer } from '../../../src/midnight/vault-notes.js';
import type { PoolTheChainHolds } from './deposit-on-device.js';
import type { VaultOnChainOnTheWire } from './vault-worker-wire.js';

/** One note as this device's pool records it. */
export interface PoolNote {
  readonly nonce: Hex;
  readonly token: Hex;
  readonly value: bigint;
  readonly createdIn?: Hex;
}

export interface DeviceHoldingsDoors {
  /** What the chain holds for the vault now, as this device's vault worker read it at the indexer the person's wallet names. */
  readonly chain: (vault: Hex) => Promise<ChainNotesView>;
  /** The vault's pool, opened on this device with this signer's own key, or `null` when the company's records hold no pool for it at all (never opened). A pool that is there and cannot be opened throws. */
  readonly pool: (vault: Hex) => Promise<readonly PoolNote[] | null>;
  /** The commitment the vault holds on the chain for one note, computed on this device. */
  readonly heldCommitmentOf: (vault: Hex, note: PoolNote) => Promise<string>;
  /** Whether the notes make the payments one at a time: `fits`, or `does-not-fit` naming the first they cannot. */
  readonly paymentsFit: (
    notes: readonly PoolNote[],
    payments: readonly { token: Hex; amount: bigint }[]
  ) => Promise<PaymentsFitAnswer>;
  /** Notes this device's records name as the vault's that its pool may not hold yet; absent, every unpooled note is ignored. */
  readonly accountedFor?: (vault: Hex) => Promise<readonly PoolNote[]>;
  /** Files again under this seat the pool and journals the chain vouches for, before any read; what it could not take is
   * said as the read's answer, and the notes it rebuilt are counted as `accountedFor`'s are. */
  readonly fileAgain?: (
    vault: Hex,
    held: (note: PoolNote) => Promise<boolean>
  ) => Promise<Pick<PoolTheChainHolds, 'answer' | 'said'> & { readonly notes?: readonly PoolNote[] }>;
}

/** A vault's read as its vault worker answers it when the chain holds the vault. */
type OnChainOnTheWire = Extract<VaultOnChainOnTheWire, { readonly onChain: true }>;

/** The parts of a read of a vault this reader reads: this device's own, in its vault worker. */
export type ChainNotesView = { readonly onChain: boolean } & Partial<
  Pick<OnChainOnTheWire, 'notes' | 'notesFromThisBuild' | 'notesWhy' | 'publicBalances' | 'publicBalancesWhy'>
>;

/** Where an unreadable answer broke: the chain could not be asked or shows no vault, the chain's ledger is not the shape this build reads, or this device has no record of notes the chain holds. */
type UnreadableBecause = 'chain' | 'layout' | 'record';

/* The chain and this device's record set side by side. `unfiled` (no pool record while the chain holds notes) is given
 * only when `privateNotes` asks; `held` and `fits` read it as unreadable, so an unfiled note is never spendable money. */
type Reconciled =
  | { readonly of: 'notes'; readonly notes: readonly PoolNote[] }
  | { readonly of: 'nothing-yet' }
  | { readonly of: 'unreadable'; readonly why: string; readonly because: UnreadableBecause; readonly cause?: unknown }
  | { readonly of: 'unfiled'; readonly onChain: number }
  | { readonly of: 'contradicted'; readonly why: string };

/** The pool, only if the chain agrees with it both ways, by `poolAgainstChain`: the comparison the service makes. */
async function reconciled(doors: DeviceHoldingsDoors, vault: Hex, unfiledIsAnAnswer = false): Promise<Reconciled> {
  let view: ChainNotesView;
  try {
    view = await doors.chain(vault);
  } catch (e) {
    return {
      of: 'unreadable',
      because: 'chain',
      cause: e,
      why: `the chain could not be asked what this vault holds: ${messageOf(e)}`
    };
  }
  if (view?.onChain !== true) {
    return { of: 'unreadable', because: 'chain', why: 'the chain shows no vault at this address yet' };
  }
  if (!Array.isArray(view.notes)) {
    return {
      of: 'unreadable',
      because: 'chain',
      why: 'the chain was read and did not say which notes this vault holds'
    };
  }
  if (view.notesFromThisBuild !== true) {
    return {
      of: 'unreadable',
      because: 'layout',
      why:
        'the read of the chain did not confirm that this vault is laid out the way this version of the product ' +
        `reads one, so which notes it holds is not known${typeof view.notesWhy === 'string' ? `: ${view.notesWhy}` : ''}`
    };
  }
  const onChain = new Set(view.notes.map((n) => String(n).toLowerCase()));
  if (doors.fileAgain === undefined) return againstTheChain(doors, vault, onChain, [], unfiledIsAnAnswer);
  const filed = await doors.fileAgain(vault, async (note) =>
    onChain.has((await doors.heldCommitmentOf(vault, note)).toLowerCase())
  );
  /* What a seat that left filed and this device could not take is said, never summed past. */
  if (filed.said.length > 0) return { of: 'contradicted', why: `${filed.said.join('. ')}.` };
  return againstTheChain(doors, vault, onChain, filed.notes ?? [], unfiledIsAnAnswer);
}

/** The pool this device believes against the notes the chain holds for the vault (`onChain`), once. */
async function againstTheChain(
  doors: DeviceHoldingsDoors,
  vault: Hex,
  onChain: ReadonlySet<string>,
  rebuilt: readonly PoolNote[],
  unfiledIsAnAnswer: boolean
): Promise<Reconciled> {
  const filed = await doors.pool(vault);
  if (filed === null) {
    if (onChain.size === 0) return { of: 'nothing-yet' };
    if (unfiledIsAnAnswer) return { of: 'unfiled', onChain: onChain.size };
    return {
      of: 'unreadable',
      because: 'record',
      why: `the chain holds ${onChain.size} note(s) for this vault and this device has no record of its notes`
    };
  }
  const notes = filed;
  const held: { note: PoolNote; commitment: string }[] = [];
  for (const note of notes) held.push({ note, commitment: (await doors.heldCommitmentOf(vault, note)).toLowerCase() });
  const named: { note: PoolNote; commitment: string }[] = [];
  for (const note of [...((await doors.accountedFor?.(vault)) ?? []), ...rebuilt]) {
    named.push({ note, commitment: (await doors.heldCommitmentOf(vault, note)).toLowerCase() });
  }
  const verdict = poolAgainstChain(held, { has: (c) => onChain.has(c), size: BigInt(onChain.size) }, named);
  if (verdict.of === 'pool-claims-more') {
    return {
      of: 'contradicted',
      why:
        `${verdict.missing.length} of the ${notes.length} note(s) this vault's record holds are not among the notes the ` +
        'chain holds for it, so the record claims money the vault cannot spend'
    };
  }
  if (verdict.of === 'counts-differ') {
    return {
      of: 'contradicted',
      why: `this vault's record holds ${verdict.poolHolds} note(s) and counts one of them more than once, so it counts money twice`
    };
  }
  /* Notes nothing here names are left out: never the vault's to spend, and never a reason to stop reading. */
  return { of: 'notes', notes: [...notes, ...verdict.recovered] };
}

/** What a screen is told of a vault's private notes. `amounts` has one sum for each token asked for, in the order they were asked, and `unrecognised` counts the other tokens the vault holds a note of, none of which is summed. */
type PrivateNotesAnswer =
  | { readonly of: 'held'; readonly amounts: readonly bigint[]; readonly unrecognised: number }
  | { readonly of: 'nothing-yet' }
  | { readonly of: 'unfiled'; readonly onChain: number }
  | { readonly of: 'unreadable'; readonly why: string; readonly because: UnreadableBecause; readonly cause?: unknown }
  | { readonly of: 'contradicted'; readonly why: string };

interface DeviceVaultHoldings extends VaultHoldings {
  privateNotes(vault: string, named: readonly string[]): Promise<PrivateNotesAnswer>;
}

const NOT_FILED_HERE = 'this device has no record of the notes the chain holds for this vault';
const NO_NOTES_YET = 'this vault has no record of private notes yet, so its private money is not known';

export const deviceVaultHoldings = (doors: DeviceHoldingsDoors): DeviceVaultHoldings => ({
  privateNotes: async (vault: string, named: readonly string[]): Promise<PrivateNotesAnswer> => {
    const r = await reconciled(doors, vault as Hex, true);
    if (r.of !== 'notes') return r;
    const sums = new Map<string, bigint>();
    for (const token of named) sums.set(token.toLowerCase(), 0n);
    const others = new Set<string>();
    for (const note of r.notes) {
      const token = note.token.toLowerCase();
      const sum = sums.get(token);
      if (sum !== undefined) sums.set(token, sum + note.value);
      else if (note.value > 0n) others.add(token);
    }
    return { of: 'held', amounts: named.map((t) => sums.get(t.toLowerCase())!), unrecognised: others.size };
  },

  held: async (vault: string, form: LedgerForm, token: string): Promise<HoldingAnswer> => {
    if (form === 'unshielded') {
      const read = await publicHoldingsOfTheVault(doors, vault);
      if (read.of !== 'held') return read;
      const wanted = token.toLowerCase();
      return {
        of: 'held',
        amount: read.holdings.filter((h) => h.token.toLowerCase() === wanted).reduce((a, h) => a + h.amount, 0n)
      };
    }
    if (form !== 'shielded')
      return { of: 'unreadable', why: `"${String(form)}" is not a form money takes on Midnight` };
    const r = await reconciled(doors, vault as Hex);
    if (r.of === 'nothing-yet') return { of: 'unreadable', why: NO_NOTES_YET };
    if (r.of !== 'notes')
      return r.of === 'contradicted'
        ? { of: 'contradicted', why: r.why }
        : { of: 'unreadable', why: r.of === 'unreadable' ? r.why : NOT_FILED_HERE };
    const wanted = token.toLowerCase();
    return {
      of: 'held',
      amount: r.notes.filter((n) => n.token.toLowerCase() === wanted).reduce((a, n) => a + n.value, 0n)
    };
  },

  fits: async (vault: string, payments: readonly PaymentAsked[]): Promise<FitAnswer> => {
    if (payments.length > 0 && payments.every((p) => p.payee.kind === 'unshielded'))
      return publicPaymentsFit(doors, vault, payments);
    if (payments.some((p) => p.payee.kind !== 'shielded')) {
      return {
        of: 'unreadable',
        why: 'these payments mix private and public money, and a vault pays one run in one form'
      };
    }
    const r = await reconciled(doors, vault as Hex);
    if (r.of === 'nothing-yet') return { of: 'unreadable', why: NO_NOTES_YET };
    if (r.of !== 'notes')
      return r.of === 'contradicted'
        ? { of: 'contradicted', why: r.why }
        : { of: 'unreadable', why: r.of === 'unreadable' ? r.why : NOT_FILED_HERE };
    /* Only the walk's own answer is about the notes: anything else (the thread not starting, a payment it could not
     * read) is a failure to ask, passed on as that, never as money short. */
    const answer = await doors.paymentsFit(
      r.notes,
      payments.map((p) => ({ token: p.token as Hex, amount: p.amount }))
    );
    if (answer?.of === 'fits') return { of: 'fits' };
    if (answer?.of === 'does-not-fit') {
      /* The note-level reason ends by advising a merge, and no vault can merge notes. */
      return { of: 'does-not-fit', why: String(answer.why).replace(/\s*Merge them first[^.]*\.?\s*$/, '') };
    }
    throw new Error(
      'the check of whether this vault can make each payment did not finish on this device. Reload the page and try again'
    );
  }
});

/* ------------------------------------------------ what it holds publicly */

/** The vault's public money from the same read of the vault the private reads ask, or why it could not be read. */
async function publicHoldingsOfTheVault(doors: DeviceHoldingsDoors, vault: string): Promise<PublicHoldingsAnswer> {
  try {
    return publicHoldingsFromView(await doors.chain(vault as Hex));
  } catch (e) {
    return { of: 'unreadable', why: `the chain could not be asked what this vault holds publicly: ${messageOf(e)}` };
  }
}

/** Whether the vault's public balance of each token covers what the public payments in that token add up to. */
async function publicPaymentsFit(
  doors: DeviceHoldingsDoors,
  vault: string,
  payments: readonly PaymentAsked[]
): Promise<FitAnswer> {
  const read = await publicHoldingsOfTheVault(doors, vault);
  if (read.of !== 'held') return read;
  const asked = new Map<string, bigint>();
  for (const p of payments) asked.set(p.token.toLowerCase(), (asked.get(p.token.toLowerCase()) ?? 0n) + p.amount);
  for (const [token, amount] of asked) {
    const held = read.holdings.filter((h) => h.token.toLowerCase() === token).reduce((a, h) => a + h.amount, 0n);
    if (held < amount)
      return {
        of: 'does-not-fit',
        why: `the vault holds ${held} of token ${token} publicly and the payments in it add up to ${amount}`
      };
  }
  return { of: 'fits' };
}

/** What the vault's screen shows about its public money: every token and amount, or why it could not be read. */
export type PublicHoldingsAnswer =
  | { readonly of: 'held'; readonly holdings: readonly { readonly token: string; readonly amount: bigint }[] }
  | { readonly of: 'unreadable'; readonly why: string };

const COLOUR = /^[0-9a-f]{64}$/u;
const WHOLE = /^[0-9]+$/u;

/* The vault's public money as a read of its state gave it: an empty list is none held; anything not a list of tokens
 * and whole amounts is unreadable, never shown as nothing. */
function publicHoldingsFromView(view: unknown): PublicHoldingsAnswer {
  if (typeof view !== 'object' || view === null || !('onChain' in view) || view.onChain !== true)
    return { of: 'unreadable', why: 'the vault is not on the chain yet' };
  if (!('publicBalances' in view) || !Array.isArray(view.publicBalances)) {
    const said = 'publicBalancesWhy' in view ? view.publicBalancesWhy : undefined;
    return {
      of: 'unreadable',
      why:
        typeof said === 'string' && said !== ''
          ? said
          : 'the read of the chain did not say what this vault holds in public money'
    };
  }
  const rows: readonly unknown[] = view.publicBalances;
  const holdings: { token: string; amount: bigint }[] = [];
  for (const row of rows) {
    if (
      typeof row !== 'object' ||
      row === null ||
      !('token' in row) ||
      typeof row.token !== 'string' ||
      !COLOUR.test(row.token) ||
      !('amount' in row) ||
      typeof row.amount !== 'string' ||
      !WHOLE.test(row.amount)
    ) {
      return {
        of: 'unreadable',
        why: 'the read of the vault gave an amount this page cannot read, so none is shown'
      };
    }
    holdings.push({ token: row.token, amount: BigInt(row.amount) });
  }
  return { of: 'held', holdings };
}

/** Reads the vault now and reads its public money from that read; a failed read is unreadable, never nothing. */
export async function readPublicHoldings(chain: () => Promise<unknown>): Promise<PublicHoldingsAnswer> {
  try {
    return publicHoldingsFromView(await chain());
  } catch (e) {
    return { of: 'unreadable', why: `this vault could not be read from the chain: ${messageOf(e)}` };
  }
}
