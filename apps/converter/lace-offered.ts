/** Whether a build of this page carries Lace: never where money is real, since its window cannot show who a payment goes to. */
import { RELEASED_CONVERTERS } from 'native-token-converter';
import { isNetworkId, networkIsReal } from 'vaults-core/core/networks.js';

/** True for a test network that the library names a converter on, and for no other network. */
export const laceIsOffered = (networkId: string): boolean =>
  isNetworkId(networkId) &&
  !networkIsReal(networkId) &&
  RELEASED_CONVERTERS.some(({ networks }) => networks.includes(networkId));

/** The setting the bundler writes into the page's code. A build given no setting offers no Lace. */
export const laceSetting = (networkId: string): { readonly __LACE_OFFERED__: string } => ({
  __LACE_OFFERED__: JSON.stringify(laceIsOffered(networkId))
});
