/** The settings the application's build reads. */
interface ImportMetaEnv {
  /** The origin the wallet is served from: the only one the page opens and listens to. */
  readonly VITE_WALLET_ORIGIN?: string;
  /** `1` in a development build that sends the page's errors to the service. */
  readonly VITE_DEV_ERROR_SINK?: string;
}
