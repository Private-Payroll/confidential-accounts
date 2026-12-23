/** What a company's creation is read against: what this build compiled, and what was recorded when the company was made. */
import { operationsFromContractState, verifierKeysMatch } from 'midnight-identity/profile/contract-keys';
import type { AccountOpeningRecord } from 'vaults-core/core/types.js';
import { messageOf } from 'vaults-core/core/what-was-thrown.js';
import { readAccountDeploy, type SubmittedTransaction } from 'vaults-core/midnight/account-deploy.js';
import { CREATION_STEPS, FIRST_STEP_CIRCUITS, owedCreationStep } from 'vaults-core/midnight/deferral.js';
import { accountCircuitsIn } from 'vaults-core/midnight/vault-circuits.js';

import { refusalForCreationInsert } from '../wiring/deploy-and-handover-submission.js';
import type { AccountCreationDeps } from './account-creation.js';

/** An address as creation compares it: trimmed, in lower case, with no 0x. */
export const fold = (h: string): string => h.trim().toLowerCase().replace(/^0x/u, '');

/** The reads of a creation's deploy and later steps, each answering why it is refused or null. */
export const creationChecks = (deps: Pick<AccountCreationDeps, 'expected' | 'readers'>) => {
  const deployCheck =
    (opening: AccountOpeningRecord) =>
    async (tx: SubmittedTransaction): Promise<string | null> => {
      const verdict = readAccountDeploy(tx, {
        foundingKey: opening.foundingKey,
        verifierKeys: await deps.expected.firstKeys(),
        circuits: FIRST_STEP_CIRCUITS,
        expectedState: await deps.expected.stateOf(opening)
      });
      return 'refusal' in verdict ? verdict.refusal : null;
    };
  const insertCheck =
    (opening: AccountOpeningRecord, account: string, step: number) =>
    async (tx: SubmittedTransaction): Promise<string | null> =>
      refusalForCreationInsert(tx, {
        account,
        step,
        foundingKey: opening.foundingKey,
        expectedDataToSign: await deps.expected.insertDataToSign(account, step),
        verify: await deps.expected.verifier()
      });

  /** Reads a deploy and every later step against what was recorded when the company was made: the account they make, or why not. */
  const readAll = async (
    opening: AccountOpeningRecord,
    deploy: string,
    inserts: readonly string[]
  ): Promise<{ address: string } | { refusal: string }> => {
    try {
      const verdict = readAccountDeploy(await deps.readers.proven(new Uint8Array(Buffer.from(deploy, 'base64'))), {
        foundingKey: opening.foundingKey,
        verifierKeys: await deps.expected.firstKeys(),
        circuits: FIRST_STEP_CIRCUITS,
        expectedState: await deps.expected.stateOf(opening)
      });
      if ('refusal' in verdict) return { refusal: verdict.refusal };
      const address = fold(verdict.vault);
      if (inserts.length !== CREATION_STEPS.length - 1)
        return {
          refusal: 'this does not carry one signed update for each later step of the creation. Nothing was sent.'
        };
      for (const [i, insert] of inserts.entries()) {
        const refused = await insertCheck(
          opening,
          address,
          i + 1
        )(await deps.readers.proven(new Uint8Array(Buffer.from(insert, 'base64'))));
        if (refused !== null) return { refusal: refused };
      }
      return { address };
    } catch (e) {
      return {
        refusal: `what was sent could not be read as transactions: ${messageOf(e)}. Nothing was sent.`
      };
    }
  };

  /* The creation's first later step whose circuits the account does not all carry with this build's keys, by the rule
   * the wallet reads too; an account carrying any circuit or key this build did not compile owes the first. */
  const owedStepIn = async (state: unknown): Promise<number | null> => {
    const circuits = accountCircuitsIn(state);
    const keys = await deps.expected.allKeys(circuits);
    const expected = new Map(
      circuits.map((c) => {
        const key = keys.get(c);
        return [c, key === undefined ? [] : [key]] as const;
      })
    );
    const read = verifierKeysMatch(operationsFromContractState(state, "this company's account"), expected);
    const exact = new Set(read.mismatched.length + read.onChainOnly.length === 0 ? read.matched : []);
    return owedCreationStep((c) => exact.has(c));
  };

  return { deployCheck, insertCheck, readAll, owedStepIn };
};
