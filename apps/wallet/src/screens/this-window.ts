/** The browser window this wallet runs in, as the channel to a page reads it. */
import type { ChannelWindow } from 'midnight-identity/profile/channel';

const isAChannelWindow = (w: unknown): w is ChannelWindow =>
  typeof w === 'object' && w !== null && 'addEventListener' in w && 'location' in w;

export function thisWindow(): ChannelWindow {
  const here: unknown = window;
  if (!isAChannelWindow(here)) throw new Error('this wallet runs only in a browser window');
  return here;
}
