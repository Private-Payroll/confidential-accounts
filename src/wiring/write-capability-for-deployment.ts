/**
 * Where the fee payer comes from. It can spend its own DUST, so it must be handed in or named by settings; starting the
 * server never creates one.
 */
import type { FeePayer } from 'vaults-core/midnight/ledger.js';

import { refuseInACompanyTransaction } from '../db/postgres-store.js';
import { feePayerFrom } from '../fee-payer/client.js';
import type { WriteCapability } from './write-capability.js';

/** What was handed to this process: the wallet that pays fees, or nothing. */
export interface HandedParties {
  readonly sponsor?: FeePayer | null;
}

/**
 * The fee payer, wrapped so that any call made while a company transaction is open is refused before it reaches the
 * payer.
 */
export function guardedFeeSponsor(payer: FeePayer): FeePayer {
  const guarded =
    <A extends unknown[], T>(call: (...args: A) => Promise<T>) =>
    async (...args: A): Promise<T> => {
      refuseInACompanyTransaction('the fee payer');
      return call.apply(payer, args);
    };
  const { landed, release, payingFor, answersWithinMs } = payer;
  return {
    addFeeToHandBack: guarded(payer.addFeeToHandBack),
    ...(landed === undefined ? {} : { landed: guarded(landed) }),
    ...(release === undefined ? {} : { release: guarded(release) }),
    ...(payingFor === undefined ? {} : { payingFor: (accountId: string) => payingFor.call(payer, accountId) }),
    ...(answersWithinMs === undefined ? {} : { answersWithinMs }),
    ...(payer.oneAtATime === true ? { oneAtATime: true } : {})
  };
}

/** The settings a deployment writes by. */
type DeploymentSettings = Parameters<typeof feePayerFrom>[0];

/**
 * What this deployment can write with, or `undefined` when no fee payer is had.
 * @throws when settings name a fee payer halfway or one is handed in beside the one they name.
 */
export async function deploymentWriteCapability(
  settings: DeploymentSettings,
  wallets: HandedParties | null,
  configuredFeePayer: (settings: DeploymentSettings) => FeePayer | null = (s) => feePayerFrom(s)
): Promise<WriteCapability | undefined> {
  const configured = configuredFeePayer(settings);
  if (wallets?.sponsor && configured) {
    throw new Error(
      'a fee payer was handed to this process and its settings name another, so it did not ' +
        'start: the one that pays and the one it reports would be two different wallets. ' +
        'Remove the fee payer from the settings, or start this process without handing one in.'
    );
  }
  const chosen = wallets?.sponsor ?? configured;
  if (!chosen) return undefined;
  return { sponsor: guardedFeeSponsor(chosen) };
}
