/** `closeDeadProposal` built on a device for a proposal the chain holds open past its time or voided, with no private state. */
import { ContractState } from '@midnight-ntwrk/compact-runtime';
import * as Ledger from '@midnightntwrk/ledger-v9';
import { ProposalKind, pureCircuits as P } from 'vaults-contracts/account';
import { fromHex, toHex } from 'vaults-core/core/crypto.js';
import { CLOCK_AHEAD_SECONDS } from 'vaults-core/core/proposal-filing.js';
import { NO_KEY_FILES } from 'vaults-core/midnight/no-key-files.test-support.js';
import { aCallBuilder, type CallHanded } from 'vaults-core/testing/a-call-builder-that-builds-nothing.js';
import { TEST_SETTINGS } from 'vaults-core/testing/served-state.js';
import { describe, expect, it } from 'vitest';

import { buildExpiredClose, NotClosable } from './expired-proposal-closed.js';
import type { GovernedCallDeps } from './governed-call-builder.js';
import { anAccountLedger } from './testing/an-account-ledger-answering-only-what-a-test-hands-it.js';

const ID = 'd1'.repeat(32);
const DEADLINE = 1_800_000_000n;
const CLOSES_AT = 1_700_000_000n;

/** The proposal as the chain holds it, raised at no removal: a change with its deadline, or a run whose window ends earlier. */
const held = (open: boolean, run: boolean, removalsNow: bigint) =>
  anAccountLedger({
    removals: removalsNow,
    proposals: {
      member: (k) => open && toHex(k) === ID,
      lookup: () => ({
        kind: run ? ProposalKind.run : ProposalKind.governance,
        change: new Uint8Array(32),
        window: { opensAt: 0n, closesAt: CLOSES_AT },
        deadline: DEADLINE,
        needed: 1n,
        removals: 0n,
        withdrawKey: new Uint8Array(32),
        head: new Uint8Array(32),
        payees: 0n,
        byGrant: false
      })
    }
  });

const closing = async (at: { seconds: bigint; open?: boolean; run?: boolean; removalsNow?: bigint }) => {
  const handed: CallHanded[] = [];
  const deps: GovernedCallDeps = {
    ledger: Ledger,
    runtimeState: { deserialize: () => new ContractState() },
    accountLedger: () => held(at.open ?? true, at.run ?? false, at.removalsNow ?? 0n),
    contracts: aCallBuilder(handed),
    network: TEST_SETTINGS.networkId,
    accountCompiled: 'COMPILED',
    accountZkConfig: NO_KEY_FILES,
    accountPure: P,
    prove: async () => ({ serialize: () => new Uint8Array([7]) }),
    random: (n: number) => new Uint8Array(n),
    now: () => Number(at.seconds) * 1000
  };
  const chain = { accountState: new Uint8Array(0), parameters: new Uint8Array(0) };
  const done = await buildExpiredClose(deps, { account: 'cc'.repeat(32), proposal: ID, chain }).catch(
    (e: unknown) => e
  );
  return { done, handed };
};

const AFTER = DEADLINE + BigInt(CLOCK_AHEAD_SECONDS);

describe('a proposal past its time closed on a device', () => {
  it('builds closeDeadProposal with the proposal as its one argument and no private state', async () => {
    const { done, handed } = await closing({ seconds: AFTER });
    expect(done).toEqual({ proven: new Uint8Array([7]) });
    // RED WHEN: the close is built for another circuit, with other arguments, or handed a private state.
    expect(handed.map((h) => [h.asked.circuitId, h.asked.args, 'initialPrivateState' in h.asked])).toEqual([
      ['closeDeadProposal', [fromHex(ID)], false]
    ]);
  });

  it("is refused, building nothing, until this device's clock less a clock running ahead is past the deadline", async () => {
    const { done, handed } = await closing({ seconds: AFTER - 1n });
    // RED WHEN: a close the chain could still refuse is built, or the margin for a clock running ahead is dropped.
    expect(done).toBeInstanceOf(NotClosable);
    expect(done).toHaveProperty('nothingWasSent', true);
    expect(handed).toEqual([]);
  });

  it('is refused, building nothing, for a proposal the chain does not hold open', async () => {
    const { done, handed } = await closing({ seconds: AFTER, open: false });
    // RED WHEN: a close is built for a proposal the chain holds no record of.
    expect(done).toBeInstanceOf(NotClosable);
    expect(handed).toEqual([]);
  });

  it("reads a run's time from its window's end, not a change's deadline", async () => {
    const { done } = await closing({ seconds: CLOSES_AT + BigInt(CLOCK_AHEAD_SECONDS), run: true });
    // RED WHEN: a run is held to the deadline a change carries, or told apart by anything but its record's kind.
    expect(done).toEqual({ proven: new Uint8Array([7]) });
  });

  it('builds the close of a change raised before a removal before its deadline, and of no run on that ground', async () => {
    // RED WHEN: a change the account never carries out, being raised before a removal, waits for its deadline to be closed.
    expect((await closing({ seconds: 0n, removalsNow: 1n })).done).toEqual({ proven: new Uint8Array([7]) });
    // RED WHEN: a run raised before a removal is closed before its time on that ground alone; one more approval may pay it.
    expect((await closing({ seconds: 0n, removalsNow: 1n, run: true })).done).toBeInstanceOf(NotClosable);
  });
});
