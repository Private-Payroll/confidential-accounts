/** A seat's device as a test charges a run on it: its vault worker stood in, and the charge taken by the test's chain. */
import { inFlightInMemory, sealedOnThisDevice } from 'vaults-web-shared/in-flight-on-this-device.js';
import { type ChargeDoors, type ChargeInFlight, type chargeTheRunHere } from 'vaults-web-shared/run-charged-here.js';
import type { CompanyRecordsHere } from 'vaults-web-shared/run-rebuilt-here.js';

import {
  ADDRESS,
  chargedOnChain,
  CO,
  KEY,
  recordsSecretOf,
  type Seat,
  takenByTheChain
} from './a-company-whose-signers-change-on-the-chain.test-support.js';

/** A charge a seat's vault worker was asked to build, as it was asked. */
export type ClearRunAsked = Parameters<ChargeDoors['builder']['clearRun']>[0];

/**
 * `s`'s device as it charges a run: its vault worker builds the charge as a transaction the test's chain reads, and
 * proves nothing; each charge it is asked to build is kept in `asked` when given.
 */
export const chargingOn = (
  s: Seat,
  records: CompanyRecordsHere,
  asked?: ClearRunAsked[]
): Parameters<typeof chargeTheRunHere>[0] => ({
  records,
  accountId: CO,
  viewingKey: KEY,
  account: ADDRESS,
  indexer: async () => ({ indexerUri: 'http://indexer.test', indexerWsUri: 'ws://indexer.test' }),
  builder: {
    chainAtOneBlock: async () => ({
      accountState: 'AS',
      parameters: 'PP',
      vaultState: '',
      zswapState: '',
      blockHash: 'b'
    }),
    eventsOf: async () => {
      throw new Error('no events are read in this test');
    },
    createdBy: async () => {
      throw new Error('no vault is read in this test');
    },
    clearRun: async (input: ClearRunAsked) => {
      asked?.push(input);
      return {
        tx: Buffer.from(
          JSON.stringify({ signer: s.seat, order: { circuit: 'clearRun', proposal: input.run.proposal } })
        ).toString('base64'),
        spent: '0'
      };
    },
    runCharged: async (input: { proposal: string }) =>
      chargedOnChain.has(String(input.proposal).toLowerCase()) ? 'charged' : 'open'
  },
  handOver: takenByTheChain,
  chargesInFlight: sealedOnThisDevice<ChargeInFlight>(
    inFlightInMemory(),
    { signerId: s.seat, wrappingSecret: recordsSecretOf(s) },
    'charge'
  ),
  sleep: async () => undefined,
  waitMs: 40,
  everyMs: 1
});
