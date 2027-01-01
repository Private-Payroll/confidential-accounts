/** The settings the wallet's build reads. */
interface ImportMetaEnv {
  /** The origin of the application that may frame the wallet and ask it to act. */
  readonly VITE_APP_ORIGIN?: string;
  /** The origin of the token converter, when it may open this wallet too. */
  readonly VITE_CONVERTER_ORIGIN?: string;
  /** `1` in a development build, whose origins may be http on this machine. */
  readonly VITE_ALLOW_LOCALHOST_ORIGIN?: string;
  /** `1` in a development build that sends the page's errors to the service. */
  readonly VITE_DEV_ERROR_SINK?: string;
}
