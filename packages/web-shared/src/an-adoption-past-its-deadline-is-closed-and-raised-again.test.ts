/** A vault's adoption left open past its deadline, or raised before a removal, is closed on the chain by the device, then raised again. */
import { describe, expect, it } from 'vitest';

import { createCompanyVault } from './vault-created-and-started.js';
import {
  ACCOUNT,
  builder,
  pacing,
  serviceFrom,
  theWalletOver,
  VAULT,
  walletRead,
  walletReadsTheVault
} from './vault-operation.test-support.js';
import { ada, committeeKey, heldByThem } from './vault-secret-run.test-support.js';
import type { VaultBuilderClient } from './vault-worker-client.js';

/** The chain a press reads: an adoption raised and approved once, of two needed, open until it is closed, past its
 * deadline unless `expired` is false; with `outrun`, raised before a signer was removed. */
const pressedOn = async (log: string[], outrun = false, expired = true) => {
  const chain = { open: true, expired };
  const a = ada([walletRead(committeeKey)], log);
  const b: VaultBuilderClient = {
    ...builder(log),
    governedCall: async (i) => {
      log.push(`built ${i.order.circuit}`);
      if (i.order.circuit === 'propose') throw new Error('stand-in: the raise is not proved here');
      return { tx: `T-${i.order.circuit}` };
    },
    closeExpired: async (i) => {
      log.push(`built closeDeadProposal of ${i.proposal.slice(0, 4)}`);
      return { tx: 'T-close' };
    },
    startStanding: async () => ({
      standing: {
        adopted: false,
        retired: false,
        everStarted: false,
        removals: 0,
        adoption: {
          proposal: 'a1'.repeat(32),
          payload: 'a2'.repeat(32),
          named: 'a3'.repeat(32),
          salt: 'a4'.repeat(32),
          open: chain.open,
          approvals: chain.open ? 1 : 0,
          needed: 2,
          stale: chain.open && outrun,
          approvedHere: false,
          ...(chain.open && chain.expired ? { expired: true as const } : {})
        }
      }
    })
  };
  const service = serviceFrom([heldByThem], log, {
    startAccountCall: async (_v, body) => {
      log.push(`sent ${body.call}`);
      if (body.call === 'closeDeadProposal') chain.open = false;
      return { txRef: 't' };
    },
    startSecret: async () => ({ txRef: 't' }),
    startCopy: async () => ({ txRef: 't' })
  });
  return createCompanyVault(
    {
      ...pacing,
      ...walletReadsTheVault,
      ...a,
      account: ACCOUNT,
      service,
      handOver: theWalletOver(service, async () => undefined),
      builder: b
    },
    { resume: VAULT }
  ).catch((x: unknown) => x);
};

describe("a vault's adoption past its deadline", () => {
  it('is closed on the chain before anything else, and raised again once the chain shows it closed', async () => {
    const log: string[] = [];
    await pressedOn(log);
    const steps = log.filter((l) => l.startsWith('built ') || l.startsWith('sent '));
    // RED WHEN: the expired adoption is approved, or raised again while the chain still holds it open.
    expect(steps.slice(0, 3)).toEqual(['built closeDeadProposal of a1a1', 'sent closeDeadProposal', 'built propose']);
  });

  it('is closed and raised again also when a signer was removed since it was raised', async () => {
    const log: string[] = [];
    const ended = await pressedOn(log, true);
    const steps = log.filter((l) => l.startsWith('built ') || l.startsWith('sent '));
    // RED WHEN: an adoption outrun by a removal is refused as outrun before its close, so it stays open for ever.
    expect(steps.slice(0, 3)).toEqual(['built closeDeadProposal of a1a1', 'sent closeDeadProposal', 'built propose']);
    expect(ended instanceof Error ? ended.message : String(ended)).not.toMatch(/never carry that adoption out/u);
  });
});

describe("a vault's adoption raised before a removal, inside its deadline", () => {
  it('is closed on the chain at once, and raised again once the chain shows it closed', async () => {
    const log: string[] = [];
    const ended = await pressedOn(log, true, false);
    const steps = log.filter((l) => l.startsWith('built ') || l.startsWith('sent '));
    // RED WHEN: an adoption the chain never carries out stops the press until its deadline instead of being closed.
    expect(steps.slice(0, 3)).toEqual(['built closeDeadProposal of a1a1', 'sent closeDeadProposal', 'built propose']);
    expect(ended instanceof Error ? ended.message : String(ended)).not.toMatch(/never carry that adoption out/u);
  });
});
