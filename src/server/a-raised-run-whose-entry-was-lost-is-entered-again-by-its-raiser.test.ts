/*
 * A raise changes its run in place. The run and its proposal are entered before anything is sent; where that entry is
 * lost all the same, the seat that raised it enters it at its next read, and never an older copy of the run.
 */
import { type Hex, signingPublicKeyOf } from 'vaults-core/core/crypto.js';
import { signProposalFiling } from 'vaults-core/core/proposal-filing.js';
import { signRunFiling } from 'vaults-core/core/run-filing.js';
import type { SealedProposal, SealedRun } from 'vaults-core/core/types.js';
import type { ManifestEntry } from 'vaults-core/midnight/record-manifest.js';
import { type LegRaiseDoors } from 'vaults-web-shared/leg-raise-doors.js';
import { type OwnRunsEntered, runsListedEntering } from 'vaults-web-shared/own-run-unentered.js';
import { raiseRunOnDevice, sendRaiseFromDevice } from 'vaults-web-shared/payroll-run-on-device.js';
import { letGoOfEntered } from 'vaults-web-shared/record-entered-here.js';
import { runsListedHere } from 'vaults-web-shared/run-rebuilt-here.js';
import { RecordWithheld } from 'vaults-web-shared/sealed-store-refusals.js';
import { withLeftOut } from 'vaults-web-shared/vault-page-doors.js';
import { describe, expect, vi } from 'vitest';

import {
  ADA,
  BO,
  CO,
  entriesHeld,
  fileDatabaseOwner,
  keptNow,
  KEY,
  readCompany,
  type Seat,
  seatBoAs,
  sendAs
} from './a-company-of-two-seats.test-support.js';
import {
  atTime,
  type FiledRaise,
  it,
  NOW,
  open,
  RAISE,
  raisingOn,
  recordsOn,
  runId,
  withItsRunEnteredAt
} from './a-leg-is-raised-on-the-device.test-support.js';

vi.mock('midnight-identity/network', async (original) =>
  (await import('../testing/a-test-network.js')).aBuildForTheTestNetwork(original)
);

/* Bo may raise a run too, so one of his can stand after one of Ada's. */
seatBoAs('admin');

const secretOf = (s: Seat): Hex => s.signingSecret as Hex;
/** `s`'s wallet reading the company's runs, with the door that enters what its own seat raised. */
const walletOf = (s: Seat, over: Partial<OwnRunsEntered> = {}) => ({
  ...recordsOn(s),
  ownRuns: {
    own: signingPublicKeyOf(secretOf(s)),
    keys: KEY,
    entered: s.entered,
    called: async (key: string) =>
      key.toLowerCase() === signingPublicKeyOf(secretOf(ADA)).toLowerCase() ? 'Ada' : null,
    nowInSeconds: () => BigInt(NOW),
    ...over
  }
});
const named = (e: ManifestEntry): string => `${e.store}:${e.id}:${e.version}`;
const enteredSince = async (before: number): Promise<string[]> => (await entriesHeld(CO)).slice(before).map(named);
const keptRun = async (): Promise<SealedRun> => (await readCompany((r) => r.getRun(runId)))!;
const proposalsOf = async (): Promise<SealedProposal[]> => {
  const { proposalIds } = await keptRun();
  return (await readCompany((r) => r.listProposals())).filter((p) => proposalIds?.includes(p.id));
};
/** Ada's device sending a raise written down earlier, its proposals read as the service stores them. */
const sendingAgain = (records = raisingOn(ADA).records): LegRaiseDoors => {
  const doors = raisingOn(ADA);
  return {
    ...doors,
    records,
    service: { ...doors.service, sealedProposals: () => readCompany((r) => r.listProposals()) }
  };
};
/**
 * Leaves the run at `version` and its newest proposal filed without their entries, as they would be if the service kept
 * the filings and lost the entries.
 */
const itsEntriesLost = async (version: number): Promise<void> => {
  const id = (await keptRun()).proposalIds!.at(-1)!;
  await fileDatabaseOwner()`DELETE FROM manifest_entries WHERE company = ${CO} AND record_key = ${`run:run:${runId}`} AND version = ${version}`;
  await fileDatabaseOwner()`DELETE FROM manifest_entries WHERE company = ${CO} AND record_key = ${`proposal:proposal:${id}`} AND version = ${1}`;
};
/** Ada raises the run, her window closes before it is sent, and its entries are lost. */
const raisedAndNotEntered = async (): Promise<void> => {
  const doors = raisingOn(ADA);
  const cut: LegRaiseDoors = {
    ...doors,
    handOver: { ...doors.handOver, toChain: () => Promise.reject(new Error('the window closed')) }
  };
  await expect(raiseRunOnDevice(cut, { runId, ...RAISE })).rejects.toThrow('the window closed');
  await itsEntriesLost(2);
};
/** A raise of the run made on `by`'s device `later` seconds on, as it would be filed, and not filed. */
const raiseMade = async (later: number, by = ADA): Promise<FiledRaise> => {
  const held: FiledRaise[] = [];
  const doors = raisingOn(by, NOW + later);
  const caught: LegRaiseDoors = {
    ...doors,
    service: {
      ...doors.service,
      file: async (_company, b) => {
        held.push(b);
        throw new Error('held');
      }
    }
  };
  const closesAt = String(Number(RAISE.closesAt) + later);
  await atTime(NOW + later, () =>
    expect(raiseRunOnDevice(caught, { runId, ...RAISE, closesAt })).rejects.toThrow('held')
  );
  return held[0]!;
};
/** The raise posted with its entries, its run's signed again at `version`: both were made before either was filed. */
const posted = async (b: FiledRaise, version = 2, by = ADA): Promise<void> => {
  const body = JSON.stringify(withItsRunEnteredAt(b, version, by));
  const r = await sendAs(by.person)(`/api/accounts/${CO}/proposals`, { method: 'POST', body });
  expect(r.status).toBe(200);
};
/** The service holds it withdrawn, so its run may let it go. */
const letGo = async (b: FiledRaise): Promise<void> => {
  const p = (await readCompany((r) => r.getProposal(b.proposal.id)))!;
  await keptNow.proposal({ ...p, status: 'cancelled' });
};
/** The chain held it and closed it as withdrawn. */
const withdrawnOnTheChain = async (b: FiledRaise): Promise<void> => {
  open.set(b.proposal.chainId, 1);
  await recordsOn(ADA).roundsOnChain!([b.proposal.chainId]);
  open.delete(b.proposal.chainId);
};
const refusedAndNothingEntered = async (records: Parameters<typeof runsListedHere>[0], why: RegExp): Promise<void> => {
  const before = (await entriesHeld(CO)).length;
  const read = runsListedHere(records);
  await expect(read).rejects.toBeInstanceOf(RecordWithheld);
  await expect(read).rejects.toThrow(why);
  expect(await enteredSince(before)).toEqual([]);
};
const NOT_THE_NEWEST = /this wallet cannot tell that it is the newest/u;

describe('A RAISE CUT BETWEEN ITS FILING AND ITS SEND', () => {
  it('HAS ITS RUN AND PROPOSAL ENTERED BEFORE ANYTHING IS SENT, AND ONE THAT NEVER LANDS IS SENT AGAIN AS ITSELF', async () => {
    const before = (await entriesHeld(CO)).length;
    const doors = raisingOn(ADA);
    let atTheSend: string[] = [];
    const cut: LegRaiseDoors = {
      ...doors,
      handOver: {
        ...doors.handOver,
        toChain: async () => {
          atTheSend = await enteredSince(before);
          throw new Error('the window closed');
        }
      }
    };
    await expect(raiseRunOnDevice(cut, { runId, ...RAISE })).rejects.toThrow('the window closed');
    const [p] = await proposalsOf();
    /* RED WHEN: the wait for the chain falls between the run's filing and its entry, so a window cut in it stops every run. */
    expect(atTheSend).toEqual([`run:${runId}:2`, `proposal:${p!.id}:1`]);
    expect(open.size).toBe(0);
    expect((await runsListedHere(recordsOn(BO))).map((r) => r.id)).toContain(runId);
    const sent = await sendRaiseFromDevice(sendingAgain(), { viewingKey: KEY, runId });
    /* RED WHEN: a press again makes a second proposal, or changes the run once more. */
    expect([sent.id, (await proposalsOf()).length, open.size]).toEqual([p!.id, 1, 1]);
    expect(await enteredSince(before)).toEqual(atTheSend);
  });
});

describe('A RUN CHANGED BY A RAISE AND NEVER ENTERED', () => {
  it('SENDS NOTHING, IS ENTERED BY THE SEAT THAT RAISED IT WHERE IT READS THE RUNS, AND THE SAME RAISE GOES ON', async () => {
    const before = (await entriesHeld(CO)).length;
    await raisedAndNotEntered();
    const [p] = await proposalsOf();
    /* RED WHEN: a raise whose run is not entered is sent. */
    expect([open.size, await enteredSince(before)]).toEqual([0, []]);
    const ada = walletOf(ADA);
    /* RED WHEN: the raiser's own run stops every run of the company for ever. */
    expect((await runsListedHere(ada)).map((r) => r.id)).toContain(runId);
    expect(await enteredSince(before)).toEqual([`run:${runId}:2`, `proposal:${p!.id}:1`]);
    expect((await runsListedHere(recordsOn(BO))).map((r) => r.id)).toContain(runId);
    const sent = await sendRaiseFromDevice(sendingAgain(ada), { viewingKey: KEY, runId });
    expect([sent.id, (await proposalsOf()).length, open.size]).toEqual([p!.id, 1, 1]);
    expect((await enteredSince(before)).length).toBe(2);
  });

  it('IS ENTERED BY NO OTHER SEAT, NOR FROM A PAGE, AND EACH IS TOLD WHO ENTERS IT', async () => {
    await raisedAndNotEntered();
    /* RED WHEN: another seat's wallet enters a run it did not raise, or says only that the service withholds it. */
    await refusedAndNothingEntered(walletOf(BO), /entered the next time Ada opens a payroll run in their own wallet/u);
    await refusedAndNothingEntered(recordsOn(ADA), /the next time the signer whose seat ends in [0-9a-f]{6} opens/u);
    await runsListedHere(walletOf(ADA));
  });

  it('IS ENTERED OVER AN EARLIER RAISE THAT IS OVER, AND NOT WHILE THAT ONE IS LIVE', async () => {
    const [first, second] = [await raiseMade(0), await raiseMade(60)];
    await posted(first);
    await letGo(first);
    await posted(second, 3);
    await itsEntriesLost(3);
    open.set(first.proposal.chainId, 1);
    /* RED WHEN: a run that lets go of a raise the chain still holds open is entered. */
    await refusedAndNothingEntered(walletOf(ADA), NOT_THE_NEWEST);
    await withdrawnOnTheChain(first);
    const before = (await entriesHeld(CO)).length;
    await runsListedHere(walletOf(ADA));
    expect(await enteredSince(before)).toEqual([`run:${runId}:3`, `proposal:${second.proposal.id}:1`]);
  });

  it('IS NEVER PUT BACK OVER A NEWER RAISE, EVEN ONE WITHDRAWN SINCE', async () => {
    const [first, second] = [await raiseMade(0), await raiseMade(60)];
    await posted(first);
    await itsEntriesLost(2);
    const older = await keptRun();
    await letGo(first);
    await posted(second);
    const served = { ...walletOf(ADA), runs: async () => [older] };
    const runs = async () => [
      ...(await readCompany((r) => r.listRuns())).filter((r) => r.id !== runId),
      ...(await served.runs())
    ];
    open.set(second.proposal.chainId, 1);
    await refusedAndNothingEntered({ ...served, runs }, NOT_THE_NEWEST);
    await withdrawnOnTheChain(second);
    /* RED WHEN: an older copy of the run, signed by this seat and never entered, is entered over the newer one. */
    await refusedAndNothingEntered({ ...served, runs }, NOT_THE_NEWEST);
  });

  /** The company's runs as a service lists them with `run` in the raised run's place. */
  const servedWith = (run: SealedRun) => ({
    ...walletOf(ADA),
    runs: async () => (await readCompany((r) => r.listRuns())).map((r) => (r.id === runId ? run : r))
  });
  /** The run as kept, changed by `over` and signed by Ada's seat again, on a page opened since: one that filed it would know. */
  const signedAgain = async (over: Partial<SealedRun>): Promise<SealedRun> => {
    letGoOfEntered(CO, () => true);
    const { wiring, filedBy: _signed, ...kept } = await keptRun();
    return { ...signRunFiling(CO, { ...kept, ...over }, secretOf(ADA)), wiring };
  };

  it("IS NEVER PUT BACK OVER ANOTHER SEAT'S NEWER RAISE THAT THE RECORDS NAME", async () => {
    const [first, bos] = [await raiseMade(0), await raiseMade(60, BO)];
    await posted(first);
    await itsEntriesLost(2);
    const older = await keptRun();
    await letGo(first);
    await posted(bos, 2, BO);
    /* RED WHEN: only this seat's own later raises stop an older copy, so Bo's raise is undone by Ada's next read. */
    await refusedAndNothingEntered(servedWith(older), NOT_THE_NEWEST);
  });

  it("IS NEVER PUT BACK OVER THIS SEAT'S OWN NEWER RAISE THAT THE RECORDS DO NOT NAME EITHER", async () => {
    const [first, second] = [await raiseMade(0), await raiseMade(60)];
    await posted(first);
    await itsEntriesLost(2);
    const older = await keptRun();
    await letGo(first);
    await posted(second);
    await itsEntriesLost(2);
    /* RED WHEN: only the raises the records name stop an older copy, so of two never entered the older one is entered. */
    await refusedAndNothingEntered(servedWith(older), NOT_THE_NEWEST);
    await withdrawnOnTheChain(first);
    await runsListedHere(walletOf(ADA));
  });

  it('IS NOT ENTERED WHERE ONE OF THE PROPOSALS IT LISTS IS NOT GIVEN', async () => {
    await raisedAndNotEntered();
    const two = await signedAgain({ proposalIds: [...(await keptRun()).proposalIds!, 'prp_notgivenhere'] });
    /* RED WHEN: one proposal given is enough, so a run is dated though a newer raise of it is withheld. */
    await refusedAndNothingEntered(servedWith(two), NOT_THE_NEWEST);
    await runsListedHere(walletOf(ADA));
  });

  it('IS NOT ENTERED IN ANY STANDING BUT RAISED', async () => {
    await raisedAndNotEntered();
    for (const status of ['draft', 'settled'] as const)
      /* RED WHEN: a run is entered whatever it says of itself, though only a raise changes one in place. */
      await refusedAndNothingEntered(servedWith(await signedAgain({ status })), NOT_THE_NEWEST);
    await runsListedHere(walletOf(ADA));
  });

  it('IS NOT ENTERED WHILE A PROPOSAL IS LEFT OUT FOR THE KEY IT WAS SEALED UNDER', async () => {
    await raisedAndNotEntered();
    const ada = walletOf(ADA);
    const leftOut = async () =>
      withLeftOut(await ada.proposals(), new Map([['prp_undertheoldkey', 'it is sealed under an older key']]), []);
    const before = (await entriesHeld(CO)).length;
    /* RED WHEN: a list with a proposal left out is judged as if it were whole: the one left out may be the newer raise. */
    await expect(runsListedEntering(ada, leftOut)).rejects.toThrow(NOT_THE_NEWEST);
    expect(await enteredSince(before)).toEqual([]);
    await runsListedHere(ada);
  });

  it('WHOSE RAISER MAY NO LONGER FILE IS SAID AS THAT, AND NOBODY IS TOLD TO WAIT FOR THEM OR TO FILE IT AGAIN', async () => {
    await raisedAndNotEntered();
    const bo = walletOf(BO);
    const left = new Map([[signingPublicKeyOf(secretOf(ADA)).toLowerCase() as Hex, {}]]);
    /* Ada's removal is raised, and nothing of hers was entered before it. */
    const directory: typeof bo.directory = async (asked) => {
      const here = await bo.directory(asked);
      return { ...here, records: { ...here.records, leaving: left } };
    };
    const said = await runsListedHere({ ...bo, directory }).then(() => 'the runs were given', String);
    /* RED WHEN: people are sent to a signer who cannot enter it, or told that whoever filed it files it again. */
    expect(said).toMatch(/Ada raised it, its entry was never kept, and that seat may not file runs/u);
    expect(said).toMatch(/nobody can enter it.*Tell whoever runs the company's service/u);
    expect(said).not.toMatch(/files it again|the next time/u);
    await runsListedHere(walletOf(ADA));
  });

  it('IS NOT ENTERED WITHOUT ITS PROPOSAL, OR WITH ONE THIS SEAT DID NOT SIGN', async () => {
    await raisedAndNotEntered();
    const [p] = await proposalsOf();
    const ada = walletOf(ADA);
    const others = async () => (await ada.proposals()).filter((x) => x.id !== p!.id);
    /* RED WHEN: a run is entered on its own word, with no proposal to date it by. */
    await refusedAndNothingEntered({ ...ada, proposals: others }, NOT_THE_NEWEST);
    const bos = { ...p!, ...signProposalFiling(CO, p!, secretOf(BO)) };
    /* RED WHEN: a run is dated by a proposal another seat signed. */
    await refusedAndNothingEntered({ ...ada, proposals: async () => [...(await others()), bos] }, NOT_THE_NEWEST);
    await runsListedHere(ada);
  });
});
