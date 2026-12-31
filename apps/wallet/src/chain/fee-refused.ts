/** Why this wallet paid no fee and sent nothing. */
import { messageOf } from 'vaults-core/core/what-was-thrown.js';

/** What a thrown value says, with no full stop, so it can stand inside a sentence. */
export const said = (e: unknown): string => messageOf(e).replace(/\.\s*$/u, '');

/** Why the person's own DUST paid no fee. `just-used`: the network says this DUST paid the last fee. */
export type OwnFeeUnpaid = 'declined' | 'too-little-dust' | 'just-used' | 'not-paid';

/** A send the wallet refused before anything was handed to anyone: nothing was paid and nothing was sent. */
export class FeeRefused extends Error {
  readonly nothingWasSent = true as const;
  /** Why, without what it says of what was paid and sent, for a call somebody else holds a copy of. */
  readonly reason: string;
  constructor(message: string, reason: string = message, options?: ErrorOptions) {
    super(message, options);
    this.reason = reason;
    this.name = 'FeeRefused';
  }
}

/** This wallet paid no fee from its own DUST and sent nothing, and why. */
export class OwnFeeNotPaid extends FeeRefused {
  constructor(
    readonly why: OwnFeeUnpaid,
    message: string,
    reason: string = message
  ) {
    super(message, reason);
    this.name = 'OwnFeeNotPaid';
  }
}
