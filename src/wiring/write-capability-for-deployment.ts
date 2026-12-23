/**
 * Where each of the five a deployment writes with comes from: three are its own facts, read and never invented; the
 * fee payer and the company's side can spend, so they are handed in or named by settings, never acquired by starting.
 */
import {
  MIN_CHARACTER_CLASSES,
  MIN_PASSWORD_LENGTH,
  PasswordValidationError,
  validatePassword
} from '@midnightntwrk/midnight-js-utils';
import { coinlessCustomer } from 'vaults-core/midnight/coinless-customer.js';
import { compiledAccountContract } from 'vaults-core/midnight/compiled-account.js';
import type { FeeSponsor } from 'vaults-core/midnight/ledger.js';
import type { CustomerWallet } from 'vaults-core/midnight/providers.js';

import { refuseInACompanyTransaction } from '../db/postgres-store.js';
import { feePayerFrom } from '../fee-payer/client.js';
import { loadMaintenanceAuthority } from '../midnight/authority-file.js';
import { theNetwork } from '../network-setting.js';
import { privateStatePassword, type Settings } from '../settings.js';
import { storeDir } from './deployment.js';
import type { WriteCapability } from './write-capability.js';

/** The two parties a funded wallet becomes: two members, since one of them spends. */
export interface FundedParties {
  readonly customer: CustomerWallet;
  readonly sponsor: FeeSponsor;
}

/** What was handed to this process: both parties, one, or neither. */
export interface HandedParties {
  readonly customer?: CustomerWallet | null;
  readonly sponsor?: FeeSponsor | null;
}

/** Refuses a private-state key the store would refuse, by the store's own rule, saying what a usable one is. */
const refuseAKeyTheStoreWouldRefuse = (key: string): void => {
  try {
    validatePassword(key);
  } catch (e) {
    if (!(e instanceof PasswordValidationError)) throw e;
    throw new Error(
      `MIDNIGHT_PRIVATE_STATE_PASSWORD is set, and the private state store would refuse it (${e.reason}), so this ` +
        'deployment did not start. Set it to at least ' +
        `${MIN_PASSWORD_LENGTH} characters drawn from at least ` +
        `${MIN_CHARACTER_CLASSES} kinds (lowercase, uppercase, digits, symbols), with no long run of one character ` +
        'and no run of sequential ones.',
      { cause: e }
    );
  }
};

/**
 * The private state key, fetched when it is used and never defaulted: a default is a store every deployment can open.
 * A set key the store would refuse is refused here, at start, not at the store's first write.
 * @param setting reads the key as the settings hold it when it is asked for, so it is never kept
 */
export function storagePasswordFrom(setting: () => string | undefined): () => Promise<string> {
  const set = setting();
  if (set) refuseAKeyTheStoreWouldRefuse(set);
  return async () => {
    const key = setting();
    if (!key) {
      throw new Error(
        'this deployment has no key for its private state store, and a write is the only ' +
          'thing that needs the store opened. It is not defaulted: a default here is a store ' +
          'every deployment can open, and what is inside it is the signing material a device ' +
          'proves with.'
      );
    }
    return key;
  };
}

/** Where the compiled artefacts live, relative to a deployment's root. */
export const artifactsIn = (root: string): string => `${root}/contracts/managed`;

/**
 * What this deployment can write with, or `undefined` with nothing read, when no fee payer or no company's side is had.
 * @throws when settings name a fee payer halfway, or one is handed in beside the one they name, or a piece will not resolve.
 */
/** The fee payer, refusing every call that reaches it while a company transaction is open, before the payer is asked. */
export const guardedFeeSponsor = (payer: FeeSponsor): FeeSponsor => {
  const first = (): void => {
    refuseInACompanyTransaction('the fee payer');
  };
  const { landed, addFeeToHandBack, done } = payer;
  return {
    addFeeAndFinalise: async (tx, ttl) => {
      first();
      return payer.addFeeAndFinalise(tx, ttl);
    },
    submit: async (tx) => {
      first();
      return payer.submit(tx);
    },
    release: async (booking) => {
      first();
      return payer.release(booking);
    },
    payingFor: (accountId) => {
      payer.payingFor(accountId);
    },
    capacity: async () => {
      first();
      return payer.capacity();
    },
    ...(landed === undefined
      ? {}
      : {
          landed: async (tx: unknown, deadline: Date) => {
            first();
            return landed.call(payer, tx, deadline);
          }
        }),
    ...(addFeeToHandBack === undefined
      ? {}
      : {
          addFeeToHandBack: async (tx: unknown, ttl: Date) => {
            first();
            return addFeeToHandBack.call(payer, tx, ttl);
          }
        }),
    ...(done === undefined
      ? {}
      : {
          done: async (booking: string) => {
            first();
            return done.call(payer, booking);
          }
        }),
    ...(payer.paysNothing === true ? { paysNothing: true } : {})
  };
};

/** The settings a deployment writes by. */
type DeploymentSettings = Parameters<typeof feePayerFrom>[0] & Pick<Settings, 'MIDNIGHT_NETWORK_ID'>;

export async function deploymentWriteCapability(
  root: string,
  settings: DeploymentSettings,
  wallets: HandedParties | null,
  configuredFeePayer: (settings: DeploymentSettings) => FeeSponsor | null = (s) => feePayerFrom(s)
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
  const sponsor = guardedFeeSponsor(chosen);
  /* The company's side holds nothing unless one was handed in: a company's money comes from its own signer's device. */
  const customer = wallets?.customer ?? (await coinlessCustomer());
  return {
    /* Read, never chosen: whoever holds it can change which proofs the contract accepts, outside the company's threshold. */
    maintenanceAuthority: loadMaintenanceAuthority(storeDir(root, theNetwork(settings))),
    compiled: await compiledAccountContract(artifactsIn(root)),
    customer,
    sponsor,
    storagePassword: storagePasswordFrom(privateStatePassword)
  };
}
