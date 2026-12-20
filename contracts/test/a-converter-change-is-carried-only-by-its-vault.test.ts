/** The account's half of a vault's converter change: only that vault carries it, at the seat bar, as approved. */
import { describe, expect, it } from 'vitest';

import { pureCircuits, VaultChange } from '../managed/contract/index.js';
import { AccountSimulator, change, privateStateFor, retirePayloadOf } from './simulator.js';

const A = privateStateFor(1);
const B = privateStateFor(2);
const C = privateStateFor(3);

const bytes = (n: number) => new Uint8Array(32).fill(n);
const NOW = 1_800_000_000;
const PAYROLL = bytes(0xa1);
const TREASURY = bytes(0xb2);
const CONVERTER = bytes(0xc7);

const converterPayloadOf = (vault: Uint8Array) =>
  pureCircuits.vaultChangePayload(VaultChange.converter, vault, CONVERTER);

const approved = async (sim: AccountSimulator, payload: Uint8Array, seed: number, approvers = [B]) => {
  const c = change(0n, seed);
  await sim.as(sim.applying(A, c)).propose(payload);
  const id = sim.proposalId(payload, c.salt);
  for (const a of approvers) await sim.as(sim.applying(a, c)).approve(id);
  return { id, salt: c.salt };
};

/* A company of three at threshold 2 whose seat bar is 3, with PAYROLL adopted. */
const company = async () => {
  const sim = await AccountSimulator.liveAccount([A, B, C], 2n);
  sim.at(NOW);
  const bar = await approved(sim, pureCircuits.setPolicyBarPayload(3n), 41);
  await sim.as(sim.applying(A, change(0n, 41))).setPolicyBar(3n, bar.id);
  await sim.adoptVault(PAYROLL, [A, B]);
  return sim;
};

describe("a converter change, the account's half", () => {
  it('needs the seat bar, not the threshold alone, and closes its proposal once carried', async () => {
    const sim = await company();
    const p = await approved(sim, converterPayloadOf(PAYROLL), 42);
    /* RED WHEN the converter kind stops asking requireSeatBar: the threshold alone would name a converter. */
    await expect(sim.vaultGovernance(p.id, PAYROLL, VaultChange.converter, CONVERTER, p.salt)).rejects.toThrow(
      /needs as many approvals as a policy change needs, and at least the threshold/
    );
    await sim.as(sim.applying(C, change(0n, 42))).approve(p.id);
    await sim.vaultGovernance(p.id, PAYROLL, VaultChange.converter, CONVERTER, p.salt);
    /* RED WHEN a converter change retires the vault, or leaves its proposal open to be carried again. */
    expect(sim.adopted(PAYROLL)).toBe(true);
    expect(sim.isOpen(p.id)).toBe(false);
  });

  it('a retirement approval is no converter change, and a converter approval no retirement', async () => {
    const sim = await company();
    const retire = await approved(sim, retirePayloadOf(PAYROLL), 43, [B, C]);
    /* RED WHEN the change's kind and what it names are not in its proposal id: one approval would carry either change. */
    await expect(
      sim.vaultGovernance(retire.id, PAYROLL, VaultChange.converter, CONVERTER, retire.salt)
    ).rejects.toThrow(/that proposal does not authorise this change to this vault/);
    /* RED WHEN the kind alone is left out: the retirement's own subject would carry a converter change. */
    await expect(
      sim.vaultGovernance(retire.id, PAYROLL, VaultChange.converter, new Uint8Array(32), retire.salt)
    ).rejects.toThrow(/that proposal does not authorise this change to this vault/);
    const conv = await approved(sim, converterPayloadOf(PAYROLL), 44, [B, C]);
    await expect(sim.retireVault(conv.id, PAYROLL, conv.salt)).rejects.toThrow(
      /that proposal does not authorise this change to this vault/
    );
    expect(sim.adopted(PAYROLL)).toBe(true);
  });

  it('only the vault it names, adopted and not retired, carries it', async () => {
    const sim = await company();
    await sim.adoptVault(TREASURY, [A, B], 393);
    const p = await approved(sim, converterPayloadOf(PAYROLL), 45, [B, C]);
    /* RED WHEN the account stops asking who called: another vault, or a person, could set a vault's converter. */
    await expect(
      sim.vaultGovernance(p.id, PAYROLL, VaultChange.converter, CONVERTER, p.salt, TREASURY)
    ).rejects.toThrow(/only that vault can make this call to the account/);
    await expect(sim.vaultGovernance(p.id, PAYROLL, VaultChange.converter, CONVERTER, p.salt, null)).rejects.toThrow(
      /only that vault can make this call to the account/
    );
    const stray = await approved(sim, converterPayloadOf(bytes(0xd4)), 46, [B, C]);
    /* RED WHEN the converter kind skips the adoption check: an unadopted contract could carry it. */
    await expect(
      sim.vaultGovernance(stray.id, bytes(0xd4), VaultChange.converter, CONVERTER, stray.salt)
    ).rejects.toThrow(/this account has not adopted that vault, or has retired it/);
  });
});
