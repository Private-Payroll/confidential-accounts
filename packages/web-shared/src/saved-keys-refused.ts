/** The saved keys the service holds now are older than what the wallet last read for this tab, or are gone. */
export const WENT_BACK =
  'what is saved for you here is older than what this tab already read, or is gone, ' +
  'so it has not been taken in place of what this tab holds. Something has changed on the ' +
  'server that this page cannot explain. Do not close or reload this tab or sign out until it is understood.';

/** A second answer, in a tab the wallet already read the saved keys for, from a wallet that is not the same one. */
export const NOT_THE_SAME_WALLET =
  'the wallet that answered is not the one that read your saved keys for this tab, so nothing it ' +
  'gave has been used. Answer with the wallet you signed in with.';
/** The wallet did not say what the keys saved for this person hold, a second answer came from another wallet than the
 * one that read them for this tab, or it gave a vault's secret not asked. Nothing was used and nothing was written. */
export class SavedKeysDidNotOpen extends Error {}
/**
 * What is saved for this person is older than what this tab already read, or is
 * gone. It is not taken in place of what this tab holds.
 */
export class SavedKeysWentBack extends Error {}
