/** What a company's creation is read against: what this build compiled, and what was recorded when the company was made. */
import type { AccountOpeningRecord } from '../core/types.js';
import { messageOf } from '../core/what-was-thrown.js';
import { CREATION_STEPS } from '../midnight/deferral.js';
import { readAccountDeploy, refusalForCreationInsert } from '../wiring/vault-submission.js';
import type { AccountCreationDeps } from './account-creation.js';

/** An address as creation compares it: trimmed, in lower case, with no 0x. */
export const fold = (h: string): string => h.trim().toLowerCase().replace(/^0x/u, '');

/** The reads of a creation's deploy and second step, each answering why it is refused or null. */
export const creationChecks = (deps: Pick<AccountCreationDeps, 'expected' | 'readers'>) => {
  const deployCheck =
    (opening: AccountOpeningRecord) =>
    async (tx: unknown): Promise<string | null> => {
      const verdict = readAccountDeploy(tx, {
        foundingKey: opening.foundingKey,
        verifierKeys: await deps.expected.firstKeys(),
        circuits: CREATION_STEPS.first,
        expectedState: await deps.expected.stateOf(opening)
      });
      return 'refusal' in verdict ? verdict.refusal : null;
    };
  const insertCheck =
    (opening: AccountOpeningRecord, account: string) =>
    async (tx: unknown): Promise<string | null> =>
      refusalForCreationInsert(tx, {
        account,
        foundingKey: opening.foundingKey,
        expectedDataToSign: await deps.expected.insertDataToSign(account),
        verify: await deps.expected.verifier()
      });

  /** Reads a deploy and its second step against what was recorded when the company was made: the account they make, or why not. */
  const readBoth = async (
    opening: AccountOpeningRecord,
    deploy: string,
    insert: string
  ): Promise<{ address: string } | { refusal: string }> => {
    try {
      const verdict = readAccountDeploy(await deps.readers.proven(new Uint8Array(Buffer.from(deploy, 'base64'))), {
        foundingKey: opening.foundingKey,
        verifierKeys: await deps.expected.firstKeys(),
        circuits: CREATION_STEPS.first,
        expectedState: await deps.expected.stateOf(opening)
      });
      if ('refusal' in verdict) return { refusal: verdict.refusal };
      const address = fold(verdict.vault);
      const insertRefused = await insertCheck(
        opening,
        address
      )(await deps.readers.proven(new Uint8Array(Buffer.from(insert, 'base64'))));
      return insertRefused !== null ? { refusal: insertRefused } : { address };
    } catch (e) {
      return {
        refusal: `what was sent could not be read as transactions: ${messageOf(e)}. Nothing was sent.`
      };
    }
  };

  return { deployCheck, insertCheck, readBoth };
};
