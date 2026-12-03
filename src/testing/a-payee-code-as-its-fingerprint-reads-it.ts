import type { JoinCode } from 'midnight-identity/profile/join-code';

/** `code` as `payeeCodeFingerprint` reads a payee's: its committee key and the parts a payee's code carries; throws for any other code. */
export const aPayeesCode = (code: JoinCode) => {
  if (code.parts.kind !== 'payee') throw new Error('this code is not a payee code');
  return { committeeKey: code.committeeKey, parts: code.parts };
};
