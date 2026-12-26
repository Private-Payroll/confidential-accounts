/** Why a device's check of the company's records stopped at a batch, and how that is said to a person. */
import type { Hex } from '../core/crypto.js';

/**
 * A key whose directory entry this device cannot open, for want of a key of the company: it says neither that a seat
 * holds the key nor that none does.
 */
export const UNOPENED: unique symbol = Symbol('an entry not opened here');

/** Why a check stopped, and nothing past it is believed. `seq` is the batch it stopped at. */
export type TransitionStop =
  /**
   * What the service did not give. `movedBy`: the seat that anchored last in the block of the head not reached, which held
   * `anchorsInBlock`; `recovery`: a recovery the quorum approved moved the anchor on, so it gave up what is not followed.
   */
  | {
      readonly stop: 'not-given';
      readonly seq: number;
      readonly what: string;
      readonly movedBy?: string;
      readonly anchorsInBlock?: number;
      readonly recovery?: true;
    }
  /** `anchoredBy` is the key whose signature over the header verifies, or null when none does. */
  | { readonly stop: 'dishonest'; readonly seq: number; readonly anchoredBy: Hex | null; readonly why: string }
  /** A signer of the batch is one whose entry this device cannot open yet (`UNOPENED`): neither honest nor false here. */
  | { readonly stop: 'unreadable'; readonly seq: number; readonly anchoredBy: Hex | null };

/** Whose signature a batch carries, in words. */
const signedBySaid = (anchoredBy: Hex | null): string =>
  anchoredBy === null
    ? 'Its signature does not verify, so which seat made it cannot be said'
    : `It was signed by the key ${anchoredBy}`;

/** A check's stop, in words a person can act on: the service's doing, or the key's. */
export const transitionStopSaid = (s: TransitionStop): string =>
  s.stop === 'unreadable'
    ? `batch ${s.seq + 1} of the company's records was made with a signer whose entry this device cannot open yet, because it is ` +
      'sealed under a key of the company this device has not opened, so nothing from it on is read here. Open the company with ' +
      'your wallet. If you are still waiting for your seat in the company, wait until a signer admits you. ' +
      `${signedBySaid(s.anchoredBy)}. If every signer sees this with the company opened in their wallet, the way past it is a recovery they approve`
    : s.stop === 'not-given'
      ? s.recovery === true
        ? `the company's signers recovered its records on the chain after batch ${s.seq}, the last this device checked, and this device ` +
          'cannot follow the recovery from what it kept. If the recovery resumed from a batch further back than those this device keeps ' +
          "whole, the quorum gave up the batches after it - its doing, not the service's - and checking the company's records from the " +
          `first batch reads on from it; if not, the service is withholding ${s.what} of batch ${s.seq + 1}, and a device that kept it files it again`
        : `the service did not give ${s.what} of batch ${s.seq + 1} of the company's records, so nothing from it on can be believed. ` +
          'Reload the page; if it happens again, the service is withholding it, and a device that kept it files it again' +
          (s.movedBy === undefined
            ? ''
            : s.anchorsInBlock !== undefined && s.anchorsInBlock > 1
              ? `. The seat ${s.movedBy} anchored last in the block that moved the anchor past it, which held ${s.anchorsInBlock} anchors, so the ` +
                "seat that moved it may be another of them; if no device kept it, the company's seats can recover past it"
              : `. The seat ${s.movedBy} moved the anchor past it; if no device kept it, the company's seats can recover past it, and if that ` +
                'seat keeps doing so, remove it')
      : `batch ${s.seq + 1} of the company's records is not honest: ${s.why}. ` +
        signedBySaid(s.anchoredBy) +
        ", and nothing from it on can be believed. Tell the company's other seats: the way past it is a recovery they approve";
