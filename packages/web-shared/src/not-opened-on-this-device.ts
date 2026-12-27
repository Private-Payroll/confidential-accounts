/** The refusal a device gives for a proposal it could not open or check from the company's own records. */
import { RefusedBecause } from 'vaults-core/core/refused-because.js';

/** Why this device could not read the company's record of a proposal itself. Nothing is built without it. */
export class NotOpenedOnThisDevice extends RefusedBecause {
  /** The kind its sealed record names, where it was opened far enough to read one before it was refused. */
  readonly kind?: string;
  /** Set when the only refusal is that the seat that filed it has left and filed past what its retirement kept: no device acts on it. */
  readonly passedOver?: true;
  constructor(why: string, options?: { cause?: unknown; kind?: string; passedOver?: true }) {
    super(why, 'Nothing was built or sent.', options);
    this.name = 'NotOpenedOnThisDevice';
    if (options?.kind !== undefined) this.kind = options.kind;
    if (options?.passedOver === true) this.passedOver = true;
  }
}
