/**
 * Finishes, from this wallet, a removal the chain carried out and nobody finished: files its retirement, then does what
 * follows.
 */
import type { Hex } from 'vaults-core/core/crypto.js';
import { ownEntryFiledAgain } from 'vaults-web-shared/own-entry-filed-again.js';
import { carriedRemovalFinishedHere, retirementsOwedFiledHere } from 'vaults-web-shared/signer-removed-on-device.js';

import type { CompanyReach, keptReach } from './company-reach.js';
import { codeOfError, type StepContext, type StepEnd } from './definition.js';
import type { Handed } from './hand-over-in-the-wallet.js';
import { removalDoorsFor } from './removal-doors.js';
import type { AfterRemovalCarried } from './remove-signer.js';
import { removalReachFor } from './roster-for-a-removal.js';
import { ActionStopped } from './run.js';
import { rotationDoorsIn } from './upkeep-rotation-doors.js';
import { endOfTheChange } from './vault-secrets-changed-here.js';

/** Whether the chain no longer holds `leaf` and the company's directory still holds its entry as not retired. */
export const removalUnfinishedIn = async (r: CompanyReach, leaf: string): Promise<boolean> => {
  if ((await r.holders()).seats.some((x) => x.toLowerCase() === leaf)) return false;
  const here = await r.judges.directoryHereFor(r.accountId, r.label, r.account, r.companyKeys, r.roster)();
  return here.dir.seats.some((x) => x.seat.toLowerCase() === leaf && x.retired === null);
};

/** Said in the window where the removal is done and a vault's new secret waits for approvals, which this wallet then sets. */
const SECRETS_AWAIT_APPROVALS = { key: 'act.remove-signer.end.secrets-await-approvals' } as const;
/** Said where a vault's secret is changed only once somebody presses for it. */
const SECRETS_TO_PRESS = { key: 'act.remove-signer.end.secrets-to-press' } as const;
/** Said where the change threw, which may be before any vault was looked at. */
const SECRETS_UNFINISHED = { key: 'act.remove-signer.end.secrets-unfinished' } as const;

/**
 * The vault secrets changed on the company read again after a removal. The chain has carried the removal out, so a change that
 * could not start is told as not started, with the stop's code and never its message.
 * @returns how the step that carried the removal ends
 */
export const secretsChangedAfter = async (
  ctx: StepContext,
  afterCarried: AfterRemovalCarried,
  renewed: () => Promise<CompanyReach>,
  removed: Parameters<AfterRemovalCarried>[2]
): Promise<StepEnd> => {
  try {
    const told = await afterCarried(ctx, await renewed(), removed);
    ctx.tell({ ...told });
    const end = endOfTheChange(told);
    if (told.vaultsAwaiting > 0) ctx.show(SECRETS_AWAIT_APPROVALS);
    if (end === 'not-finished') ctx.show(SECRETS_TO_PRESS);
    return end ?? 'done';
  } catch (e) {
    ctx.show(SECRETS_UNFINISHED);
    ctx.tell(
      e instanceof ActionStopped
        ? { vaultSecrets: 'not-started' }
        : { vaultSecrets: 'not-started', vaultSecretsWhy: codeOfError(e) }
    );
    return 'not-finished';
  }
};

/**
 * Finishes the removal of `leaf`, already off the chain: files and anchors its retirement, changes the company's key
 * where that is owed, then the vault secrets. If it is already finished, nothing is filed again.
 * @returns how the step that carried the removal ends
 */
export const finishTheRemoval = async (
  ctx: StepContext,
  read: ReturnType<typeof keptReach>,
  reach: {
    readonly pause: (ms: number, signal: AbortSignal) => Promise<void>;
    readonly afterCarried: AfterRemovalCarried;
  },
  leaf: Hex,
  handed: Handed
): Promise<StepEnd> => {
  const r = await read.at(ctx);
  const doors = removalDoorsFor(removalReachFor(r, leaf), (ms) => reach.pause(ms, ctx.signal), handed);
  const out = await carriedRemovalFinishedHere(doors, r.companyKeys, leaf);
  ctx.tell({ rotation: out.rotation?.state ?? 'not-tried' });
  return secretsChangedAfter(
    ctx,
    reach.afterCarried,
    () => {
      read.renew();
      return read.at(ctx);
    },
    { leaf }
  );
};

/** A pause that a stop of the action ends early. */
const paused = (ms: number, signal: AbortSignal): Promise<void> =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        reject(new ActionStopped('stopped'));
      },
      { once: true }
    );
  });

/**
 * In the upkeep: files and anchors the retirement of each seat the chain removed, if the directory believes this seat.
 * Files this seat's own entry again if a former seat of the same person kept it from being believed.
 * @param mine this seat's public filing key, lower-case hex
 * @returns whether anything was filed; what could not be is told to `left`, and only a stop is thrown
 */
export const removalsFinishedInTheUpkeep = async (
  ctx: StepContext,
  r: CompanyReach,
  mine: string,
  left: () => void
): Promise<boolean> => {
  try {
    const here = await (await rotationDoorsIn(r)).records.directory();
    const own = here.dir.seats.find((x) => x.signingKey === mine);
    if (own === undefined) return await ownEntryFiledAgain(r.stepView, here, mine);
    if (own.retired !== null || !here.holders.seats.includes(own.seat)) return false;
    const doors = removalDoorsFor(r, (ms) => paused(ms, ctx.signal), { over: false });
    const done = await retirementsOwedFiledHere(doors, r.companyKeys, here);
    if (done.left.length > 0) left();
    return done.filed.length > 0;
  } catch (e) {
    if (e instanceof ActionStopped) throw e;
    left();
    return false;
  }
};
