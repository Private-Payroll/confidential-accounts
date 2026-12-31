/** The standalone wallet's fixed choices, for its page and its workers alike: nothing here looks for a page as it loads. What it keeps
 * in the browser belongs to an origin, port included, so the port in `vite.config.ts` is one of them. */
import { NETWORK } from 'midnight-identity/network';
import { buildSetting, embedderFrom } from 'midnight-identity/profile/origin';
import { endpointsOf, websocketNodeOf } from 'vaults-core/core/networks.js';

export { NETWORK };

import type { InboxHost } from 'midnight-identity/profile/inbox';

/** Where this wallet reaches its network, with the project token it was built with where the network asks for one. The
 * indexer is asked only when a person asks for their balance, because asking tells its operator their address. */
export const NETWORK_ENDPOINTS = endpointsOf(NETWORK, buildSetting);

export const INDEXER_HTTP_URL = NETWORK_ENDPOINTS.indexer;
export const INDEXER_WS_URL = NETWORK_ENDPOINTS.indexerWs;
/** The node a transaction is handed to, over its websocket. */
export const NODE_RPC_URL = websocketNodeOf(NETWORK_ENDPOINTS);
/** The indexer, as a person reads it: the host alone, for the footer and the balance card. */
export const INDEXER_HOST = new URL(INDEXER_HTTP_URL).host;

/** No host answers an inbox ask, so none is named: the card then says there is none rather than that one did not answer. */
export const INBOX_HOST: InboxHost | null = null;

/** The one page that may hold this wallet inside itself, or null for a wallet that stands alone: who may frame it, who it
 * answers, and which name its passkeys belong to. One it could not trust as an asker stops the page here. */
export const EMBEDDER: string | null = embedderFrom(buildSetting('VITE_APP_ORIGIN'));

/** Where this wallet serves its proving keys, whole, since Midnight's providers take no bare path; a page or a worker asks. */
export const keysServedHere = (): string => new URL('/keys', globalThis.location.origin).href;

/** What the person sees in the browser's passkey prompt and account picker. */
export const RP_NAME = 'Midnight Identity';
