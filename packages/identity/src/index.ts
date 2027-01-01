/** What every other product may import. Nothing here touches a browser, a disk or a network: what does is behind
 * `midnight-identity/browser`, so a server never loads it. */

export type { Commitment, PairingFailure, PairingRequest, Reveal, SealedKeys } from './devices/pairing.js';
export {
  acceptKeys,
  answerCommitment,
  askToPair,
  beginOffer,
  checkAndShow,
  digitsFor,
  numbersMatch,
  PAIRING_TTL_MS,
  PairingError,
  revealAndShow,
  sealKeys
} from './devices/pairing.js';
export { PendingOffer } from './devices/pairing.js';
export type {
  AuthorityKey,
  DerivationFailure,
  Identity,
  MoneyKey,
  MoneyKeys,
  Purpose,
  Secret
} from './keys/derivation.js';
export {
  DerivationError,
  firstUnknownWord,
  identityFromSecret,
  identityFromWords,
  newSecret,
  newWords,
  Purposes,
  SECRET_BYTES,
  secretFromWords,
  seedFromWords,
  WORD_COUNT,
  wordsFromSecret
} from './keys/derivation.js';
export { fromBase64Url, sameBytes, toBase64Url } from './passkey/bytes.js';
export type { MemoryChallengeStoreOptions } from './passkey/challenges.js';
export { MemoryChallengeStore } from './passkey/challenges.js';
export type {
  AssertionInput,
  AssertionResult,
  Expectations,
  Passkey,
  PasskeyFailure,
  RegistrationInput
} from './passkey/verify.js';
export {
  Algorithms,
  PasskeyError,
  signCountLooksCloned,
  verifyAssertion,
  verifyRegistration
} from './passkey/verify.js';
export type {
  ChallengeStore,
  KeyringStore,
  PasskeyStore,
  PieceHome,
  PieceLock,
  Received,
  WalletReader,
  WalletSpender
} from './ports.js';
export type { LockFailure, RecoveryKeypair } from './recovery/locks.js';
export {
  checkLockPlan,
  LockError,
  lockPiece,
  proveStoredPieceOpens,
  recoveryKeyOf,
  recoveryKeypair,
  unlockPiece
} from './recovery/locks.js';
export type { Piece, PieceHeader, PieceSet, Placement, RecoveryFailure, Warning } from './recovery/pieces.js';
export {
  checkPlan,
  combinePieces,
  fingerprintOf,
  hasNoMargin,
  MAX_PIECES,
  proveRecoverable,
  readPieceHeader,
  RecoveryError,
  splitSecret,
  suggestDefault,
  warningsFor
} from './recovery/pieces.js';
export type { OfferedPiece, Recovered, RecoverySession, RecoveryState, StartOptions } from './recovery/session.js';
export {
  advance,
  cancelRecovery,
  completeRecovery,
  offerPiece,
  progress,
  startRecovery,
  withdrawPiece
} from './recovery/session.js';
export type { AddressFailure, PayeeAddress } from './wallet/address.js';
export { AddressError, addressFor, payeeAddress, samePayee, shortPayee } from './wallet/address.js';
export type { NetworkName } from './wallet/network.js';
export { isNetworkName, NETWORK, networkName, NETWORKS } from './wallet/network.js';
