/**
 * Reads what a call to a vault's public deposit asks for from the call's own declared effects, trusting only its
 * transcripts, and refuses any call that asks for more than one public token, a positive amount, in one part.
 */
import { bare } from '../../../src/core/crypto.js';

/** The vault's circuit that takes a public token in. */
export const PUBLIC_DEPOSIT_ENTRY = 'depositUnshielded';

const nameOf = (entryPoint: unknown): string =>
  entryPoint instanceof Uint8Array ? new TextDecoder().decode(entryPoint) : String(entryPoint);

/** One field of a value of unknown shape, or undefined where the value is not an object. */
const fieldOf = (value: unknown, field: string): unknown =>
  typeof value === 'object' && value !== null ? Reflect.get(value, field) : undefined;

/**
 * The public tokens one transcript takes in (each lower-case hex, no prefix), or `unread` when its effects carry no
 * readable list, or `not-public` when it takes in anything else. The one reader of what a call takes in.
 */
export function publicTakesOfTranscript(
  transcript: unknown
): { colour: string; value: bigint }[] | 'unread' | 'not-public' {
  const inputs = fieldOf(fieldOf(transcript, 'effects'), 'unshieldedInputs');
  if (!(inputs instanceof Map)) return 'unread';
  const takes: { colour: string; value: bigint }[] = [];
  for (const entry of inputs) {
    const type: unknown = entry[0];
    const value: unknown = entry[1];
    if (fieldOf(type, 'tag') !== 'unshielded' || typeof value !== 'bigint') return 'not-public';
    takes.push({ colour: bare(String(fieldOf(type, 'raw'))), value });
  }
  return takes;
}

/**
 * Why a call is not a public deposit into the vault: another call, effects in both parts (`split`), unreadable effects,
 * more than a public token, a non-public token, or not exactly one positive amount of one token.
 */
export type PublicDepositCallRefusal =
  'not-the-call' | 'split' | 'unread' | 'more-than-public' | 'not-public' | 'not-one-token';

/**
 * The one token and amount a call puts into `vault`'s public deposit, or why it is not such a call. Which token and how
 * much the caller expected is the caller's own comparison; this says only what the call itself asks for.
 */
export function readPublicDepositCall(
  call: unknown,
  vault: string
): { readonly colour: string; readonly amount: bigint } | { readonly refused: PublicDepositCallRefusal } {
  const address = fieldOf(call, 'address');
  const entryPoint = fieldOf(call, 'entryPoint');
  if (
    !call ||
    entryPoint === undefined ||
    address === undefined ||
    bare(String(address)) !== bare(vault) ||
    nameOf(entryPoint) !== PUBLIC_DEPOSIT_ENTRY
  )
    return { refused: 'not-the-call' };
  const guaranteed = fieldOf(call, 'guaranteedTranscript');
  const fallible = fieldOf(call, 'fallibleTranscript');
  const present = (t: unknown) => t !== undefined && t !== null;
  if (present(guaranteed) && present(fallible)) return { refused: 'split' };
  const asked = new Map<string, bigint>();
  let transcripts = 0;
  for (const transcript of [guaranteed, fallible]) {
    if (!present(transcript)) continue;
    transcripts += 1;
    const e = fieldOf(transcript, 'effects');
    if (e === undefined || e === null) return { refused: 'unread' };
    for (const k of ['claimedNullifiers', 'claimedShieldedReceives', 'claimedShieldedSpends', 'claimedContractCalls']) {
      const list = fieldOf(e, k);
      if (!Array.isArray(list)) return { refused: 'unread' };
      if (list.length !== 0) return { refused: 'more-than-public' };
    }
    for (const k of ['shieldedMints', 'unshieldedMints', 'unshieldedOutputs', 'claimedUnshieldedSpends']) {
      const map = fieldOf(e, k);
      if (!(map instanceof Map)) return { refused: 'unread' };
      if (map.size !== 0) return { refused: 'more-than-public' };
    }
    const takes = publicTakesOfTranscript(transcript);
    if (typeof takes === 'string') return { refused: takes };
    for (const { colour, value } of takes) asked.set(colour, (asked.get(colour) ?? 0n) + value);
  }
  if (transcripts === 0) return { refused: 'unread' };
  const [only] = [...asked];
  if (asked.size !== 1 || only === undefined || !(only[1] > 0n)) return { refused: 'not-one-token' };
  return { colour: only[0], amount: only[1] };
}
