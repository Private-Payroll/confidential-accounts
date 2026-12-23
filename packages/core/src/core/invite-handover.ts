/** The sealed form of what a person's device hands over to their company. */
import type { Hex, Sealed } from './crypto.js';

/** A blob nobody without the account's viewing key can open. */
export type SealedHandover = { ephemeral: Hex } & Sealed;
