/** Whether a build of this page carries Lace: never where money is real, since its window cannot show who a payment goes to. */
import { RELEASED_CONVERTERS } from 'native-token-converter';
import { isNetworkId, networkIsReal } from 'vaults-core/core/networks.js';

/** True for a test network that the converter's library names a converter on, and for no other. */
export const laceIsOffered = (networkId: string): boolean =>
  isNetworkId(networkId) &&
  !networkIsReal(networkId) &&
  RELEASED_CONVERTERS.some(({ networks }) => networks.includes(networkId));

/** What the bundler writes in the page's code. A build that is given nothing offers no Lace. */
export const laceSetting = (networkId: string): { readonly __LACE_OFFERED__: string } => ({
  __LACE_OFFERED__: JSON.stringify(laceIsOffered(networkId))
});
