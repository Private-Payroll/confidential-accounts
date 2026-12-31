/** Every token but NIGHT that one side holds, by its raw colour, in its smallest unit and above zero. The wallet knows no name and no scale for one, so it shows none. */
export type OtherTokens = Readonly<Record<string, bigint>>;

/** NIGHT's amount and every other held token, out of the SDK's map for one side. The map is whole, so no NIGHT key is none held. */
export function splitShielded(
  balances: Readonly<Record<string, bigint>>,
  nightRaw: string
): { readonly night: bigint; readonly others: OtherTokens } {
  const others: Record<string, bigint> = {};
  for (const [colour, amount] of Object.entries(balances)) {
    if (colour === nightRaw) continue;
    if (typeof amount === 'bigint' && amount > 0n) others[colour] = amount;
  }
  return { night: balances[nightRaw] ?? 0n, others };
}

/** The other tokens in a fixed order, by colour, so that no screen reshuffles them. */
export const otherTokenLines = (others: OtherTokens): readonly (readonly [string, bigint])[] =>
  Object.entries(others)
    .filter(([, amount]) => amount > 0n)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));

/** Whether any other token is held at all. */
export const holdsAnyOther = (others: OtherTokens): boolean => Object.values(others).some((amount) => amount > 0n);

/** A colour's short form. It cannot tell two tokens apart for certain, so every caller keeps the whole colour beside it. */
export const shortColour = (colour: string): string =>
  colour.length <= 12 ? colour : `${colour.slice(0, 6)}…${colour.slice(-4)}`;

/** The amount in the token's smallest unit, grouped and never divided. */
export const smallestUnits = (amount: bigint): string => amount.toLocaleString();
