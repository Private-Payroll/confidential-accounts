/** The channel over which every page and worker of this browser hears what another did to the wallet's records. */
import { isFields } from '../value-checks.js';

/** Opens the channel. What is said on it reaches every other holder in this browser, workers and this tab's own included. */
export const openWalletChannel = (): BroadcastChannel => new BroadcastChannel('midnight-wallet');

/** The word that a wallet was taken out of this browser. */
export const forgot = (id: string) => ({ forgot: id });

/** The wallet that a word says was taken out of this browser, or null when it says something else. */
export const forgottenIn = (said: unknown): string | null =>
  isFields(said) && typeof said.forgot === 'string' ? said.forgot : null;

/**
 * Tells of each wallet taken out of this browser, for code that holds only the cache and would otherwise save it again.
 *
 * @param heard is given the wallet's id.
 * @returns the way to stop hearing.
 */
export function whenForgotten(heard: (id: string) => void): () => void {
  const channel = openWalletChannel();
  channel.onmessage = ({ data }: MessageEvent<unknown>) => {
    const id = forgottenIn(data);
    if (id !== null) heard(id);
  };
  return () => {
    channel.close();
  };
}
