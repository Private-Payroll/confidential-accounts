/** The three parts of one account's wallet: its private coins, its public ones, and the DUST that pays its fees. */
import type { FacadeState } from '@midnightntwrk/wallet-sdk-facade';

export const PARTS = ['shielded', 'unshielded', 'dust'] as const;

export type WalletPart = (typeof PARTS)[number];

export type WalletParts = Pick<FacadeState, WalletPart>;

export type StateOf<Part extends WalletPart> = WalletParts[Part];

/** How far a part has read, said alike of all three. */
export interface Standing {
  readonly connected: boolean;
  /** Whether it has read all it was last told of, which it goes on saying when its reading has failed. */
  readonly complete: boolean;
  readonly applied: bigint;
  readonly highest: bigint;
}

const byIndex = ({ progress }: Pick<StateOf<'shielded' | 'dust'>, 'progress'>): Standing => ({
  connected: progress.isConnected,
  complete: progress.isStrictlyComplete(),
  applied: progress.appliedIndex,
  highest: progress.highestRelevantWalletIndex
});

/** The library numbers what a public part reads by transaction, and the others by event. */
const STANDS: { readonly [Part in WalletPart]: (state: Pick<StateOf<Part>, 'progress'>) => Standing } = {
  shielded: byIndex,
  unshielded: ({ progress }) => ({
    connected: progress.isConnected,
    complete: progress.isStrictlyComplete(),
    applied: progress.appliedId,
    highest: progress.highestTransactionId
  }),
  dust: byIndex
};

export const standingOf = <Part extends WalletPart>(part: Part, state: Pick<StateOf<Part>, 'progress'>): Standing =>
  STANDS[part](state);
