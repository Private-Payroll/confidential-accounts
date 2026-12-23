/** The networks this product runs on, by name: the SDK writes the name into every address, so it is never the ledger's numeric enum. */
export const NETWORKS = ['undeployed', 'preview', 'preprod', 'qanet', 'stagenet', 'mainnet'] as const;

export type NetworkName = (typeof NETWORKS)[number];

export const isNetworkName = (value: string): value is NetworkName => (NETWORKS as readonly string[]).includes(value);

export function networkName(value: string): NetworkName {
  if (!isNetworkName(value)) {
    throw new Error(
      `"${value}" is not a network this product runs on. It must be one of ${NETWORKS.join(', ')} — ` +
        'and it is not a label, it is part of every address, so a wrong one produces ' +
        'addresses nothing on the real network can decode.'
    );
  }
  return value;
}

/** The one network both applications are on; it is part of every address. It lives in a leaf module so a server can read it without loading a wallet. */
export const NETWORK: NetworkName = 'preprod';
