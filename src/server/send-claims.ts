// A send held by a claim in the company's rows, so two requests, on any instance, never make one send at once.
import type express from 'express';
import { ANOTHER_REQUEST_HOLDS_IT } from 'vaults-core/core/another-request-holds-it.js';
import { WRITE_OVERDUE_AFTER_MS } from 'vaults-core/core/chain-write-bound.js';
import { NothingWasSent } from 'vaults-core/core/jobs.js';

import type { CompanyWritesAt } from '../db/company-at.js';

/** A claim held: renewed as its send's write starts, so it lapses only its bound after that, and released by its holder. */
export interface Claim {
  /** @throws nothing sent when the claim lapsed while its send waited and another request took it. */
  readonly renewed: () => Promise<void>;
  /** Releases the claim once, however often it is asked. */
  readonly release: () => Promise<void>;
}

/** Where a claim taken is renewed and released: one company's rows, by the claim's key and the position it was taken at. */
export interface ClaimPlace {
  renewClaim(key: string, position: number): Promise<boolean>;
  releaseClaim(key: string, position: number): Promise<void>;
}

/** A request's one answer: a claimed route writes it only once its claim is released, so the next request never finds it held. */
export type Answer = (status: number, body: Readonly<Record<string, unknown>>) => Promise<void>;

/** The answer to `res` written once `claim` is released. */
export const answerOnceReleased =
  (res: express.Response, claim: Pick<Claim, 'release'>): Answer =>
  async (status, body) => {
    await claim.release();
    res.status(status).json(body);
  };

/** The claim taken at `position`, as `Claim` holds it. */
export const claimAt = (place: ClaimPlace, key: string, position: number): Claim => {
  let released: Promise<void> | undefined;
  return {
    renewed: async () => {
      if (!(await place.renewClaim(key, position))) {
        throw new NothingWasSent(
          'another request took this send over while it waited to be sent, so it was not sent. Nothing was sent.'
        );
      }
    },
    release: () => (released ??= place.releaseClaim(key, position))
  };
};

/**
 * Claims `key` in `company` until it is released, or until it lapses (the chain write's overdue bound).
 * @returns the claim, or null when another request holds it.
 */
export const claimed = async (
  company: Pick<CompanyWritesAt, 'write'> & ClaimPlace,
  key: string,
  lapsesAfterMs: number = WRITE_OVERDUE_AFTER_MS
): Promise<Claim | null> => {
  const at = await company.write((ops) => ops.takeClaim(key, lapsesAfterMs));
  return at === null ? null : claimAt(company, key, at);
};

/** Thrown when another request holds the claim a send needs; nothing was sent, and the answer is `answerHeld`'s. */
export class AnotherRequestHoldsIt extends NothingWasSent {
  constructor(message: string) {
    super(message);
    this.name = 'AnotherRequestHoldsIt';
  }
}

/**
 * The one answer to a claim another request holds: 409, its code and when to ask again, and nothing sent.
 * @param fields what the route also tells, such as where the company stands.
 */
export const answerHeld = (
  res: express.Response,
  error: string,
  fields: Readonly<Record<string, unknown>> = {}
): void => {
  res.setHeader('Retry-After', String(ANOTHER_REQUEST_HOLDS_IT.retryAfterSeconds));
  res.status(409).json({ nothingWasSent: true, ...fields, error, ...ANOTHER_REQUEST_HOLDS_IT });
};
