/** The company of one, its wallet reads and the vault-start press the secret-run tests share. */
import { identityFromSecret } from 'midnight-identity';
import { committeeKeyFor } from 'midnight-identity/profile/committee-key';
import { seatBarOf, signRecordsKey } from 'midnight-identity/profile/records-key';
import { toHex } from 'vaults-core/core/crypto.js';
import { openNonceSecrets } from 'vaults-core/midnight/company-nonce-secret.js';
import { sealSecretCopy } from 'vaults-core/midnight/on-chain-seal.js';

import { leavesOfTheContract, noRetirementOnChain } from './testing/directory-seats.js';
import { invitedSeatsOfTheTestChain, proposalIdentityOfTheContract } from './testing/invitation-approved.js';
import { anchoredEntering } from './testing/record-tree-double.js';
import { createCompanyVault } from './vault-created-and-started.js';
import { type SecretReaderSources } from './vault-doors.js';
import {
  ACCOUNT,
  ADA,
  ADAS,
  builder,
  LABEL,
  pacing,
  serviceFrom,
  startDoors,
  type TestView,
  VAULT,
  view,
  walletKey,
  type walletRead,
  walletReadsTheVault
} from './vault-operation.test-support.js';
import { type DirectoryHere, directoryHere } from './vault-page-doors.js';
import type { SecretRunOnTheWire } from './vault-secret-built.js';
import type { VaultBuilderClient } from './vault-worker-client.js';

/** A secret run as the worker hands it back, with only the parts a test names and every other part empty. */
export const secretRunStandIn = (
  named: Pick<SecretRunOnTheWire, 'root' | 'payees' | 'asset' | 'copies'> & Partial<SecretRunOnTheWire>
): SecretRunOnTheWire => ({
  vault: '',
  previous: '',
  commitment: '',
  copiesRoot: '',
  count: '0',
  edge: [],
  details: '',
  nonce: '',
  salt: '',
  path: [],
  ...named
});

/** The company's directory as a device reads it when no seat has filed an entry and the account seats nobody. */
export const anEmptyDirectory = (): Promise<DirectoryHere> =>
  directoryHere({
    accountId: 'acc_empty',
    label: LABEL,
    viewingKey: '5e'.repeat(32),
    filings: async () => [],
    holders: async () => ({
      account: ACCOUNT,
      approvals: 1,
      vaultThresholds: [],
      policyBar: null,
      seatBar: seatBarOf(1, null),
      threshold: 1,
      adoptedVaults: [],
      founding: '4a'.repeat(32),
      foundingCommittee: [],
      seats: [],
      committee: []
    }),
    attested: async () => [],
    anchored: anchoredEntering('acc_empty'),
    leaves: leavesOfTheContract,
    retiredOnChain: noRetirementOnChain,
    proposalIdentity: proposalIdentityOfTheContract,
    invitedSeats: invitedSeatsOfTheTestChain
  });

const identity = identityFromSecret(new Uint8Array(32).fill(1));
export const committeeKey = committeeKeyFor(identity, LABEL) as { tag: string; value: string };
export const temporary = { tag: 'schnorr', value: walletKey(0x77) };
/* A copy of `secret` sealed to Ada's seat, as the chain keeps it; `reader` is the seat the copy is filed under. */
export const sealed = (secret: string, reader: string) =>
  sealSecretCopy({ vault: VAULT, secret, reader, sealingKey: ADA.sealingKey }).map((p) => toHex(p));
/* Ada's own doors, her wallet read stood in by `reads`, one answer per check in order, the last repeated. */
export const ada = (reads: (ReturnType<typeof walletRead> | null)[], asked: string[]) => {
  const doors = startDoors();
  const statement = signRecordsKey(identity, LABEL, ACCOUNT, doors.me.companyKey, ADAS.seat);
  let n = 0;
  const secretReaders: SecretReaderSources = {
    company: LABEL,
    read: async (v) => {
      asked.push(`wallet read ${v.slice(0, 4)}`);
      return reads[Math.min(n++, reads.length - 1)]!;
    },
    roster: async () => [
      {
        signerId: 'ada',
        userId: 'ada',
        name: 'Ada',
        filingKey: '00'.repeat(32),
        keys: {
          committeeKey,
          recordsKey: statement.recordsKey,
          recordsKeyStatement: statement.signature,
          recordsKeySeat: statement.seat
        }
      }
    ]
  };
  return { ...doors, secretReaders, mine: ADA.seat };
};
/**
 * A chain that adopted the vault and holds no secret yet: a run is open only for `openRunFor`, the vault holds `holds`,
 * and each standing asked with a secret is logged with it, plus `raise` when asked with a window.
 */
export const chainBuilder =
  (
    log: string[],
    chain: {
      openRunFor?: string;
      holds?: string;
      runInWindow?: boolean;
      runOpen?: boolean;
      runBeforeARemoval?: boolean;
      staleAdoption?: boolean;
      unadopted?: boolean;
    }
  ) =>
  (): VaultBuilderClient => ({
    ...builder(log),
    governedCall: async (i) => {
      log.push(`built ${i.order.circuit}`);
      throw new Error('stand-in: nothing is proved here');
    },
    startStanding: async (i) => {
      if (i.secret !== undefined)
        log.push(`standing with ${i.secret.slice(0, 8)}${i.window === undefined ? '' : ' raise'}`);
      const mine = (i.readers ?? [])[0] ?? '';
      return {
        standing: {
          adopted: chain.staleAdoption !== true && chain.unadopted !== true,
          retired: false,
          everStarted: false,
          removals: 0,
          adoption: {
            proposal: 'a1'.repeat(32),
            payload: 'a2'.repeat(32),
            named: 'a3'.repeat(32),
            salt: 'a4'.repeat(32),
            open: chain.staleAdoption === true,
            approvals: 0,
            needed: 1,
            stale: chain.staleAdoption === true,
            approvedHere: false
          },
          ...(i.secret === undefined
            ? {}
            : {
                secret: {
                  set: chain.holds === i.secret,
                  another: chain.holds !== undefined && chain.holds !== i.secret,
                  held: '00'.repeat(32),
                  landed: [],
                  rootIsThisRuns: true,
                  written: [false],
                  started: false,
                  run:
                    chain.openRunFor === i.secret
                      ? {
                          proposal: 'b1'.repeat(32),
                          payload: 'b2'.repeat(32),
                          named: 'b3'.repeat(32),
                          salt: 'b4'.repeat(32),
                          open: chain.runOpen ?? true,
                          approvals: 0,
                          needed: 1,
                          stale: false,
                          approvedHere: false,
                          opensAt: '1',
                          closesAt: '2',
                          inWindow: chain.runInWindow ?? true,
                          beforeARemoval: chain.runBeforeARemoval ?? false
                        }
                      : null,
                  ...(i.window === undefined
                    ? {}
                    : {
                        raise: {
                          proposal: 'b7'.repeat(32),
                          payload: 'b8'.repeat(32),
                          named: 'b9'.repeat(32),
                          salt: 'ba'.repeat(32),
                          opensAt: '1',
                          closesAt: '2'
                        }
                      })
                }
              })
        },
        ...(i.secret === undefined
          ? {}
          : {
              run: secretRunStandIn({
                root: 'b5'.repeat(32),
                payees: '1',
                asset: 'b6'.repeat(32),
                copies: [{ reader: mine, parts: sealed(i.secret, mine), path: [] }]
              })
            })
      };
    }
  });
export const heldByThem = view({
  heldByCommittee: true,
  authority: { committee: [committeeKey], threshold: 1, counter: '1', shape: 'committee' }
});
export const press = async (
  a: ReturnType<typeof ada>,
  log: string[],
  chain: {
    openRunFor?: string;
    holds?: string;
    runInWindow?: boolean;
    runOpen?: boolean;
    runBeforeARemoval?: boolean;
    staleAdoption?: boolean;
    unadopted?: boolean;
  },
  served: TestView = heldByThem
) => {
  const service = serviceFrom([served], log);
  return createCompanyVault(
    {
      ...pacing,
      ...walletReadsTheVault,
      ...a,
      account: ACCOUNT,
      service,
      builder: chainBuilder(log, chain)()
    },
    { resume: VAULT }
  ).catch((x) => x);
};
export const newest = async (a: ReturnType<typeof ada>) => {
  const rec = (await a.records('nonce-secret').get(VAULT))!;
  return {
    version: rec.version,
    secret: openNonceSecrets(rec, VAULT, ADA).secrets[0]!
  };
};
