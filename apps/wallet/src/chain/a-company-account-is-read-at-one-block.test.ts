// @vitest-environment jsdom
/** A company's account as this wallet reads it at its own indexer: one block named first, the account as of it. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import * as L from '@midnightntwrk/ledger-v9';
import { SerializedContractState, SerializedLedgerParameters } from '@midnightntwrk/midnight-js-types';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { provingKeysHere } from '../../../../contracts/test/keys-on-disk.js';
import { LATER_STEP_CIRCUITS } from '../../../../src/midnight/deferral.js';
import { accountAddressFrom } from '../../../../src/testing/branded-ids.js';

const ACCOUNT = accountAddressFrom('c0'.repeat(32));
const BLOCK = 'b7'.repeat(32);
const KEYS = join(import.meta.dirname, '..', '..', '..', '..', 'contracts', 'managed', 'keys');
const INDEXER = { indexerUri: 'https://indexer.invalid/api', indexerWsUri: 'wss://indexer.invalid/ws' };
const PUBLIC_DATA = '../../../../packages/web-shared/src/public-data.js';

/** An account carrying every circuit the creation's later steps put on it. */
const finishedAccount = (): L.ContractState => {
  const state = new L.ContractState();
  for (const circuit of LATER_STEP_CIRCUITS) {
    const op = new L.ContractOperation();
    op.verifierKey = new Uint8Array(readFileSync(join(KEYS, `${circuit}.verifier`)));
    state.setOperation(circuit, op);
  }
  return state;
};

/** The compiled account's keys are on disk only once `npm run compact` has built them. */
const ON_DISK = provingKeysHere();
let accountBytes: Uint8Array;
const parameterBytes = L.LedgerParameters.initialParameters().serialize();

/** The wallet's two readers over a stand-in indexer that names a block (or none) and holds the account (or not). */
const readersOver = async (o: { block?: boolean; account?: boolean } = {}) => {
  const asked: string[] = [];
  vi.resetModules();
  vi.doMock(PUBLIC_DATA, async (original) => ({
    ...(await original<object>()),
    publicDataProviderFor: async () => ({
      queryBlock: async () => {
        asked.push('block');
        return o.block === false ? null : { hash: BLOCK };
      },
      queryZSwapAndContractState: async (address: string, at: { blockHash: string }) => {
        asked.push(`${address.slice(0, 4)} at ${at.blockHash.slice(0, 4)}`);
        return o.account === false
          ? null
          : {
              contractState: SerializedContractState.fromBytes('v9', accountBytes),
              ledgerParameters: SerializedLedgerParameters.fromBytes('v9', parameterBytes)
            };
      }
    })
  }));
  const { liveCreationChain } = await import('./creation-chain.js');
  const { liveCompanyChain } = await import('./company-chain.js');
  return { asked, creation: liveCreationChain(INDEXER), company: liveCompanyChain(INDEXER) };
};

afterEach(() => {
  vi.doUnmock(PUBLIC_DATA);
  vi.resetModules();
});

describe.skipIf(!ON_DISK)(
  "A COMPANY'S ACCOUNT IS READ AT THE BLOCK THE INDEXER NAMES FIRST [needs contracts/managed/keys; `npm run compact` builds them]",
  () => {
    beforeAll(() => {
      accountBytes = finishedAccount().serialize();
    });
    it('a creation reads the account and the parameters at that block, and the account as finished from its decoded circuits', async () => {
      const { asked, creation } = await readersOver();
      const seen = await creation.account(ACCOUNT);
      /* RED WHEN: the account is read at any moment but the block named first. */
      expect(asked).toEqual(['block', 'c0c0 at b7b7']);
      /* RED WHEN: the state or the parameters a call is built on are anything but the bytes the indexer served. */
      expect([seen!.state, seen!.parameters]).toEqual([accountBytes, parameterBytes]);
      /* RED WHEN: the circuits are read off the served bytes without decoding them, so a finished account reads as unfinished. */
      expect(seen!.owed).toBeNull();
    });

    it('an action builds its call on the same read, each state as base64 of its bytes', async () => {
      const { asked, company } = await readersOver();
      const b64 = (bytes: Uint8Array): string => Buffer.from(bytes).toString('base64');
      /* RED WHEN: the call state crosses as anything but the block and the two states read at it. */
      expect(await company.callState(ACCOUNT)).toEqual({
        blockHash: BLOCK,
        accountState: b64(accountBytes),
        parameters: b64(parameterBytes)
      });
      expect(asked).toEqual(['block', 'c0c0 at b7b7']);
    });

    it('a block the indexer does not name, or an account it does not hold, is not read yet, by either reader', async () => {
      for (const o of [{ block: false }, { account: false }]) {
        const { creation, company } = await readersOver(o);
        /* RED WHEN: an indexer with no block, or no account at it, is answered as an account. */
        expect([await creation.account(ACCOUNT), await company.callState(ACCOUNT)], JSON.stringify(o)).toEqual([
          null,
          null
        ]);
      }
    });
  }
);
