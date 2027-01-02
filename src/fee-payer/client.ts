/** The web process's side of the fee payer: a client that holds nothing that can spend. */
import { fromBase64, toBase64 } from 'vaults-core/core/base64-bytes.js';
import { NothingWasSent } from 'vaults-core/core/nothing-was-sent.js';
import type { FeePayer } from 'vaults-core/midnight/ledger.js';
import { A_WALLET_WAITS_FOR_ITS_FEE_MS, OUR_PAYER_ANSWERS_WITHIN_MS } from 'vaults-core/midnight/payer-time.js';
import { serializedOf } from 'vaults-core/midnight/serialized-bytes.js';
import { FeeNotPaid } from 'vaults-core/midnight/sponsor.js';
import { readFinishedTransaction } from 'vaults-core/wiring/proven-submission.js';

import { FEE_PAYER_SECRET_SETTING, FEE_PAYER_URL_SETTING, type Settings } from '../settings.js';
import type { TransactionCodec } from './service.js';

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);

/** The fee payer's address as a URL, or a refusal: HTTPS anywhere, HTTP only on loopback, so the secret is never sent in the clear. */
export function feePayerAddress(raw: string): URL | string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return (
      `${FEE_PAYER_URL_SETTING} is not an address, so no fee payer was wired. Set it to ` +
      'the address the fee payer answers on, for example an https address.'
    );
  }
  if (url.username || url.password || url.search || url.hash) {
    return (
      `${FEE_PAYER_URL_SETTING} carries credentials, a query or a fragment, so no fee payer ` +
      `was wired. The secret belongs in ${FEE_PAYER_SECRET_SETTING} and nowhere else.`
    );
  }
  /* The call is resolved under this address, not beside its last segment. */
  if (!url.pathname.endsWith('/')) url.pathname += '/';
  if (url.protocol === 'https:') return url;
  if (url.protocol === 'http:' && LOOPBACK.has(url.hostname)) return url;
  return (
    `${FEE_PAYER_URL_SETTING} is not https and not this machine's own loopback, so no fee ` +
    'payer was wired: the secret would cross a network in the clear. Serve the fee payer ' +
    'behind https, or on loopback beside this process.'
  );
}

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

/**
 * The fee payer, over the network. It takes one request at a time and is told which company it pays for before each
 * one.
 */
export class RemoteFeeSponsor implements FeePayer {
  readonly oneAtATime = true;
  readonly answersWithinMs = OUR_PAYER_ANSWERS_WITHIN_MS;
  private company: string | null = null;
  constructor(
    private readonly url: URL,
    private readonly secret: string,
    private readonly codec: TransactionCodec,
    private readonly fetchImpl: Fetch = (i, init) => fetch(i, init)
  ) {}

  payingFor(accountId: string): void {
    this.company = accountId;
  }

  private async asked(body: unknown): Promise<Response> {
    return this.fetchImpl(new URL('fee', this.url).toString(), {
      method: 'POST',
      headers: { authorization: `Bearer ${this.secret}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
      /* Longer than this service waits, so the wait that ends first is always the service's own. */
      signal: AbortSignal.timeout(A_WALLET_WAITS_FOR_ITS_FEE_MS)
    });
  }

  private static async said(res: Response): Promise<Record<string, unknown>> {
    try {
      const body: unknown = await res.json();
      return typeof body === 'object' && body !== null ? { ...body } : {};
    } catch {
      return {};
    }
  }

  /** Adds the fee to a transaction its owner sends; the fee payer settles that booking by what the chain shows. */
  async addFeeToHandBack(customerFinalised: unknown, ttl: Date): Promise<{ finalised: unknown }> {
    return { finalised: await this.codec.read(fromBase64(await this.paid(customerFinalised, ttl))) };
  }

  private async paid(customerFinalised: unknown, ttl: Date): Promise<string> {
    if (this.company === null) {
      throw new NothingWasSent(
        'the fee payer was asked to pay without being told which company the transaction is ' +
          'for, and a fee is never paid without that record. Nothing was booked.'
      );
    }
    const tx = toBase64(await this.codec.write(customerFinalised));
    let res: Response;
    try {
      res = await this.asked({ company: this.company, tx, ttl: ttl.toISOString() });
    } catch (e) {
      // Nothing was sent if the request or its answer was lost, because this call never sends a transaction. If a
      // booking was made, it is released at its deadline.
      throw new FeeNotPaid('the fee payer could not be reached, so it added no fee. Nothing was sent.', e);
    }
    const body = await RemoteFeeSponsor.said(res);
    if (res.ok && typeof body.tx === 'string') return body.tx;
    const why =
      typeof body.error === 'string'
        ? body.error
        : `the fee payer answered ${res.status} and added no fee. Nothing was sent.`;
    /* 409 and 422 refuse this transaction; every other answer says the payer cannot pay now. */
    if (res.status === 409 || res.status === 422) throw new NothingWasSent(why);
    throw new FeeNotPaid(why, undefined, typeof body.until === 'number' ? body.until : null);
  }
}

/** The finalised transaction's wire form, read with the ledger's own markers; the ledger is loaded on first use. */
export const finalisedTransactionCodec = (): TransactionCodec => {
  return {
    read: readFinishedTransaction,
    async write(tx) {
      const bytes = serializedOf(tx);
      if (bytes !== null) return bytes;
      throw new Error(
        'the fee payer was handed something that is not a serialisable transaction, so nothing was sent.'
      );
    }
  };
};

/**
 * The fee payer this deployment's settings name, or `null` when they name none.
 * @throws when only one of the two settings is set, naming both.
 */
export function feePayerFrom(
  settings: Pick<Settings, typeof FEE_PAYER_URL_SETTING | typeof FEE_PAYER_SECRET_SETTING>,
  codec: TransactionCodec = finalisedTransactionCodec(),
  fetchImpl?: Fetch
): FeePayer | null {
  const raw = settings[FEE_PAYER_URL_SETTING]?.trim() ?? '';
  const secret = settings[FEE_PAYER_SECRET_SETTING] ?? '';
  if (raw === '' && secret === '') return null;
  if (raw === '' || secret === '') {
    throw new Error(
      `${raw === '' ? FEE_PAYER_SECRET_SETTING : FEE_PAYER_URL_SETTING} is set and ` +
        `${raw === '' ? FEE_PAYER_URL_SETTING : FEE_PAYER_SECRET_SETTING} is not, so this ` +
        'deployment did not start: it was configured to pay fees and could not. Set both, or ' +
        'neither for a deployment that only reads.'
    );
  }
  const address = feePayerAddress(raw);
  if (typeof address === 'string') throw new Error(address);
  return new RemoteFeeSponsor(address, secret, codec, fetchImpl);
}
