/** The wallets this interface offers: the main one, and a fixed set of subwallets. The set is a constant and never a record, so
 * a subwallet that holds money is on the screen in every browser, before and after a recovery, named or not. */

/** How many subwallets are offered. It may grow and never shrink: a person's money can be in any that was ever offered. */
const SUBWALLET_COUNT = 10;

/** The main wallet's account. */
export const MAIN_ACCOUNT = 0;

/** Each subwallet's account, which is also its number: subwallet 1 is account 1 here and in any other Midnight wallet. */
export const SUBWALLET_ACCOUNTS: readonly number[] = Object.freeze(
  Array.from({ length: SUBWALLET_COUNT }, (_, i) => i + 1)
);

/** Every account the interface will ever offer. */
export const WALLET_ACCOUNTS: readonly number[] = Object.freeze([MAIN_ACCOUNT, ...SUBWALLET_ACCOUNTS]);

/** How many subwallets the picker shows before “Show more”. */
export const OFFERED_UP_FRONT = 5;

export const isWalletAccount = (account: number): boolean => WALLET_ACCOUNTS.includes(account);

/** Refuses an account the pickers do not offer: money at one could be derived and never seen here.
 * @throws for any account outside `WALLET_ACCOUNTS` */
export function assertWalletAccount(account: number): void {
  if (!isWalletAccount(account)) throw new Error(`account ${account} is not a wallet this interface offers.`);
}

/** What an unnamed slot is called. Stable, so it survives recovery. */
export const defaultNameOf = (account: number): string =>
  account === MAIN_ACCOUNT ? 'Main wallet' : `Subwallet ${account}`;

/** The name to show: the person's, or the slot's own. */
export const displayNameOf = (account: number, names: Readonly<Record<string, string>>): string =>
  names[String(account)]?.trim() || defaultNameOf(account);

const MAIN_HUE = 231;
const SUBWALLET_HUES = [160, 35, 305, 200, 0, 55, 260, 120, 20, 180] as const;

/** The slot's own colour, never its name's, so two subwallets named alike still look apart. Every fact it carries is also text. */
export const hueOf = (account: number): number => SUBWALLET_HUES[(account - 1) % SUBWALLET_HUES.length] ?? MAIN_HUE;
