/** What a person is told when their wallet has too little DUST it can spend: whether to wait, or what makes more of it. */
import type { WalletFacade } from '@midnightntwrk/wallet-sdk';
import { isNight, unregisteredNight } from 'vaults-core/midnight/dust-registration.js';
import { withinItsTime } from 'vaults-core/midnight/payer-time.js';

/** The home screen's button that makes a wallet's NIGHT a source of DUST. */
export const TURN_NIGHT_INTO_DUST = 'Turn NIGHT into DUST';

/** The parts of the wallet read for it; a wallet that did not start its public part says nothing of its NIGHT. */
export type NightAndDust = Pick<WalletFacade, 'dust'> & Partial<Pick<WalletFacade, 'unshielded'>>;

/** The refusal is known already, so what explains it is not waited for longer than this. */
const READ_WITHIN_MS = 10_000;

const readOrNull = <T>(read: () => Promise<T>, withinMs = READ_WITHIN_MS): Promise<T | null> =>
  withinItsTime<T | null, null>(
    Promise.resolve()
      .then(read)
      .catch(() => {
        /* A part not read is told as nothing known of it. */
        return null;
      }),
    withinMs,
    () => null
  );

/** The NIGHT coins this wallet holds, and those of them that make no DUST yet; null when not read within `withinMs`. */
export const nightHeld = async (wallet: Partial<Pick<NightAndDust, 'unshielded'>>, withinMs = READ_WITHIN_MS) => {
  const read = await readOrNull(async () => wallet.unshielded?.waitForSyncedState() ?? null, withinMs);
  if (read === null) return null;
  const night = [...read.availableCoins, ...read.pendingCoins].filter(isNight);
  return { night, idle: unregisteredNight(night) };
};

/* A spend is dated at the newest block the wallet has checked, so what the balance shows now may not be spendable yet. */
const WAIT = 'your wallet has too little DUST it can spend right now to pay the network fee';

/**
 * Why the wallet cannot pay a fee, for the middle of a sentence. The button is named only for NIGHT that makes no DUST.
 *
 * @param fee The most the fee was shown to cost, in SPECKs, when it could be worked out.
 */
export async function tooLittleDustSaid(wallet: NightAndDust, fee?: bigint): Promise<string> {
  const [night, balance] = await Promise.all([
    nightHeld(wallet),
    fee === undefined ? null : readOrNull(async () => (await wallet.dust.waitForSyncedState()).balance(new Date()))
  ]);
  if (fee !== undefined && balance !== null && balance >= fee)
    return `${WAIT} (it holds enough, and can spend it in a moment: wait a moment and press again)`;
  if (night === null) return WAIT;
  const press = `open your wallet and press "${TURN_NIGHT_INTO_DUST}"`;
  if (night.night.length > night.idle.length)
    return night.idle.length > 0
      ? `${WAIT} (some of your NIGHT is making more: wait a moment and press again; for more still, ${press})`
      : `${WAIT} (your NIGHT is making more: wait a moment and press again)`;
  return night.idle.length > 0
    ? `your wallet holds too little DUST to pay the network fee (to get some, ${press})`
    : 'your wallet holds too little DUST to pay the network fee, and no NIGHT to make more';
}
