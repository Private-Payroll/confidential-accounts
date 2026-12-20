/** The two signers, the clock and the governed rounds both threshold test files share. */
import { pureCircuits } from '../managed/contract/index.js';
import { type AccountSimulator, type Change, change, privateStateFor } from './simulator.js';

/* The clock and the run's window are pinned: nothing here measures real time. */
export const VAULT_NOW = 1_800_000_000;

export const bytes = (n: number) => new Uint8Array(32).fill(n);

export const A = privateStateFor(1);
export const B = privateStateFor(2);

export const NO_VAULT = pureCircuits.noVault();

export const govChange = (seed: number): Change => change(0n, seed);
export const carrying = (sim: AccountSimulator, d: ReturnType<typeof privateStateFor>, c: Change) => sim.applying(d, c);
