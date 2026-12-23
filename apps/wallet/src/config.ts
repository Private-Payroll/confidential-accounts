/** The standalone wallet's fixed choices. What it keeps in the browser belongs to an origin, port included, so the port in
 * `vite.config.ts` is one of them. */
import { NETWORK } from 'midnight-identity/network';
import { buildSetting, embedderFrom, relyingPartyIdFor } from 'midnight-identity/profile/origin';
import { endpointsOf } from 'vaults-core/core/networks.js';

export { NETWORK };

import type { InboxHost } from 'midnight-identity/profile/inbox';

/** Where this wallet reaches its network, with the project token it was built with where the network asks for one. The
 * indexer is asked only when a person asks for their balance, because asking tells its operator their address. */
export const NETWORK_ENDPOINTS = endpointsOf(NETWORK, buildSetting);

export const INDEXER_HTTP_URL = NETWORK_ENDPOINTS.indexer;
export const INDEXER_WS_URL = NETWORK_ENDPOINTS.indexerWs;
/** The indexer, as a person reads it: the host alone, for the footer and the balance card. */
export const INDEXER_HOST = new URL(INDEXER_HTTP_URL).host;

/** No host answers an inbox ask, so none is named: the card then says there is none rather than that one did not answer. */
export const INBOX_HOST: InboxHost | null = null;

/** The one page that may hold this wallet inside itself, or null for a wallet that stands alone: who may frame it, who it
 * answers, and which name its passkeys belong to. One it could not trust as an asker stops the page here. */
export const EMBEDDER: string | null = embedderFrom(buildSetting('VITE_APP_ORIGIN'));

/** The name passkeys are made for: the site the wallet and its embedder share, because a passkey made for one host is
 * refused on the other; a standalone wallet's own host. */
export const RP_ID = relyingPartyIdFor(window.location.hostname, EMBEDDER);

export const ORIGIN = window.location.origin;

/** What the person sees in the browser's passkey prompt and account picker. */
export const RP_NAME = 'Midnight Identity';
