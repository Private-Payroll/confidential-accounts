/**
 * The wallet's own record of conversions, one row for each direction and token. It is what stops a conversion from
 * being paid twice.
 */
import type { ConversionState } from 'midnight-identity/profile/act-intents-converter';
import { isConversion, type RecordsOfOne, WalletKinds } from 'midnight-identity/store';
import type { ConverterRequest, KeptRequest, RequestDatabase } from 'native-token-converter';
import { INTENT_LIFETIME_MS } from 'vaults-core/midnight/intent-lifetime.js';

/** How a conversion ended. `not-sent`: nothing of it ever left this wallet. */
export type ConversionEnding = Exclude<ConversionState, 'may-still-land' | 'no-record'>;

/** Whose conversion it is, in the page's words and the wallet's. */
export interface ConversionToKeep {
  /** The number the page gave this one payment. */
  readonly payment: string;
  /** The account that pays and is paid. */
  readonly account: number;
  readonly request: ConverterRequest;
}

export interface KeptConversion extends ConversionToKeep {
  /** Every try that a wallet may have finished. */
  readonly txIds: readonly string[];
  /** Until when any of them can land, epoch ms; null before the first. */
  readonly landsBy: number | null;
  /** Null while it is open. */
  readonly ended: ConversionEnding | null;
}

/** Which row: there is one for each. */
export type ConversionPlace = Pick<ConverterRequest, 'networkId' | 'kind' | 'token'>;

/** The record of a conversion is here and cannot be read, so nobody knows whether one is on its way. */
export class ConversionNotReadHere extends Error {
  constructor(options?: ErrorOptions) {
    super(
      'this browser holds a record of a conversion of this token that it cannot read, so nothing was sent. What it records ' +
        'may still happen. Look at your balance, and convert this token in another browser.',
      options
    );
    this.name = 'ConversionNotReadHere';
  }
}

/** Another conversion of the same token may still land, so this one was not begun. */
export class AnotherConversionOpen extends Error {
  readonly kept: KeptConversion;
  constructor(kept: KeptConversion) {
    super('another conversion of this token has not ended yet, so this one was not started. Nothing was sent.');
    this.name = 'AnotherConversionOpen';
    this.kept = kept;
  }
}

/** The page gave the number of one payment to another. */
export class AnotherUnderThisPayment extends Error {
  constructor() {
    super('this page asked for another conversion under a payment it has already asked for. Nothing was sent.');
    this.name = 'AnotherUnderThisPayment';
  }
}

const isKept = (x: unknown): x is KeptConversion => isConversion(x);

type Found = Awaited<ReturnType<RecordsOfOne['read']>>[number];

/** The conversion in a row, or null where there is no row. @throws ConversionNotReadHere for one that cannot be read */
function inRow(rows: Found | undefined): KeptConversion | null {
  const [row] = rows ?? [];
  if (row === undefined) return null;
  if (!row.whole) throw new ConversionNotReadHere({ cause: row.why });
  if (!isKept(row.value)) throw new ConversionNotReadHere();
  return row.value;
}

const EVERY_ONE = { kind: WalletKinds.conversions, under: [] } as const;
const rowOf = ({ networkId, kind, token }: ConversionPlace) => ({
  kind: WalletKinds.conversions,
  sub: [networkId, kind, token]
});

const isTheSame = (here: ConversionToKeep, asked: ConversionToKeep): boolean =>
  here.account === asked.account &&
  (['networkId', 'converter', 'kind', 'token', 'amount', 'to'] as const).every(
    (field) => here.request[field] === asked.request[field]
  );

const entryOf = ({ request, txIds, ended }: KeptConversion): KeptRequest => ({
  request,
  txIds,
  closed: ended !== null
});

/**
 * The row after the library has changed it. The time a try can land by only ever moves later, and is written together
 * with the try's id.
 */
function changedRow(here: KeptConversion, next: KeptRequest, ending: ConversionEnding): KeptConversion {
  const isTriedAgain = next.txIds.some((id) => !here.txIds.includes(id));
  const landsBy = isTriedAgain ? Math.max(here.landsBy ?? 0, Date.now() + INTENT_LIFETIME_MS) : here.landsBy;
  return {
    ...here,
    txIds: next.txIds,
    landsBy: next.txIds.length === 0 ? null : landsBy,
    ended: here.ended ?? (next.closed ? ending : null)
  };
}

/*
 * The library is loaded only when a conversion is asked for, so a screen that imports this file does not wait for it.
 */
const library = () => import('native-token-converter');

/**
 * The row of one request, as the library's rules over it read and write it.
 *
 * @param ending What a change that closes the request writes down as its end, which the library itself does not tell.
 */
async function databaseOf(
  records: RecordsOfOne,
  request: ConverterRequest,
  ending: ConversionEnding
): Promise<RequestDatabase> {
  const { ClosedRequest, LostRequest } = await library();
  const row = rowOf(request);
  /**
   * A row is given to another conversion only once the one in it is closed. So if this request is no longer there, it
   * was closed.
   */
  const its = (rows: Found | undefined, nonce: string): KeptConversion | null => {
    const here = inRow(rows);
    if (here !== null && here.request.nonce !== nonce) throw new ClosedRequest();
    return here;
  };
  return {
    get: async (nonce) => {
      const here = its((await records.read([row]))[0], nonce);
      return here === null ? undefined : entryOf(here);
    },
    all: async () => {
      const here = inRow((await records.read([row]))[0]);
      return here === null ? [] : [entryOf(here)];
    },
    update: (nonce, change) =>
      records.change([row], ([rows]) => {
        const here = its(rows, nonce);
        /* A row is made only by `begin`, so one that is missing here was lost. */
        if (here === null) throw new LostRequest();
        return { put: [{ ...row, value: changedRow(here, change(entryOf(here)), ending) }], answer: undefined };
      })
  };
}

/** The conversions of one wallet, as its store keeps them. */
export interface ConversionsKept {
  /** @throws ConversionNotReadHere for one that is there and cannot be read */
  readonly at: (place: ConversionPlace) => Promise<KeptConversion | null>;
  /**
   * Keeps a conversion before it is built: the kept one for the same payment, else in place of one over or never tried.
   * @throws AnotherConversionOpen, AnotherUnderThisPayment, ConversionNotReadHere
   */
  readonly begin: (asked: ConversionToKeep) => Promise<KeptConversion>;
  /** @throws ClosedRequest or LostRequest of the library */
  readonly attempts: (request: ConverterRequest) => Promise<readonly string[]>;
  /** Keeps the id of a try, with until when it can land. @throws ClosedRequest or LostRequest of the library */
  readonly save: (request: ConverterRequest, txId: string) => Promise<void>;
  /**
   * Removes a try that never left this wallet, and closes the conversion if it has no other try. Says whether it
   * closed.
   */
  readonly notSent: (request: ConverterRequest, txId: string | null) => Promise<boolean>;
  /**
   * Closes a conversion that has ended. `seen` are the ids that were looked for. Says whether it closed: it does not if
   * another try was saved meanwhile.
   */
  readonly over: (request: ConverterRequest, seen: readonly string[], ending: ConversionEnding) => Promise<boolean>;
}

/** @param records Those of the wallet that is open, whose own key seals them: the same for each of its accounts. */
export function conversionsKept(records: RecordsOfOne): ConversionsKept {
  const rules = async (request: ConverterRequest, ending: ConversionEnding = 'not-sent') => {
    const { OpenRequests } = await library();
    return new OpenRequests(await databaseOf(records, request, ending));
  };
  return {
    at: async (place) => inRow((await records.read([rowOf(place)]))[0]),
    begin: (asked) => {
      const row = rowOf(asked.request);
      return records.change([row, EVERY_ONE], ([rows, all = []]) => {
        const here = inRow(rows);
        if (here?.payment === asked.payment) {
          if (!isTheSame(here, asked)) throw new AnotherUnderThisPayment();
          return { answer: here };
        }
        if (all.some((one) => one.whole && isKept(one.value) && one.value.payment === asked.payment))
          throw new AnotherUnderThisPayment();
        if (here !== null && here.ended === null && here.txIds.length > 0) throw new AnotherConversionOpen(here);
        const { payment, account, request } = asked;
        const begun: KeptConversion = { payment, account, request, txIds: [], landsBy: null, ended: null };
        return { put: [{ ...row, value: begun }], answer: begun };
      });
    },
    attempts: async (request) => (await rules(request)).attempts(request),
    save: async (request, txId) => (await rules(request)).save(request, txId),
    notSent: async (request, txId) => {
      const { ConverterError } = await library();
      const stopped = new ConverterError({
        request,
        stage: 'not asked',
        sentBefore: false,
        txId: txId ?? undefined,
        cause: undefined
      });
      return (await rules(request)).closeIfUnpaid(stopped);
    },
    over: async (request, seen, ending) => (await rules(request, ending)).close(request, seen)
  };
}
