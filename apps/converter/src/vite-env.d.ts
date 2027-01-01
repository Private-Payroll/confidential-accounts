/// <reference types="vite/client" />

/** The repository's address, set by the build. */
declare const __SOURCE_URL__: string;

/** The network the build is for, as the screens say it. */
declare const __SHOWN_NETWORK__: import('../network-setting.js').ShownNetwork;

interface ImportMetaEnv {
  /** Where the wallet is served. */
  readonly VITE_WALLET_ORIGIN?: string;
}
