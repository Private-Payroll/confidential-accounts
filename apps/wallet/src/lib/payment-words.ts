/** How one payment is named: what it pays, and enough of who to know them by. */
import { nightFromStars } from '../chain/amount.js';

export const paymentWords = ({
  stars,
  recipientBech32
}: {
  readonly stars: string | bigint;
  readonly recipientBech32: string;
}): string => `${nightFromStars(BigInt(stars))} tNIGHT to ${recipientBech32.slice(0, 20)}…${recipientBech32.slice(-8)}`;
