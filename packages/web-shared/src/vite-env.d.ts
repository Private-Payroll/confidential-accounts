/// <reference types="vite/client" />
/** The settings the shared browser code reads from whichever application builds it. */
interface ImportMetaEnv {
  /** `1` in a development build that sends the page's errors to the service. */
  readonly VITE_DEV_ERROR_SINK?: string;
}
