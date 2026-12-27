/** Finishing a company founded in this wallet, as one action in three steps (the account sent, then finished, then the
 * founding seat's seal), each sent by this wallet and reading from the chain where it stands. */
import { type AccountAddress, readAccountAddress, readCompanyLabel } from 'midnight-identity/profile/company-label';
import type { CreationUpdate } from 'midnight-identity/profile/contract-keys';
import { accountOfCreation } from 'vaults-web-shared/keyring-blob.js';

import { pinCompany } from './company-pin.js';
import type { ActionDefinition, ActionStep, ShownLine, StepContext } from './definition.js';
import { carriedIfShort, creationBuilt, deployExpected, stepExpected, stepSigned } from './finish-company-built.js';
import { type Found, foundingRead, refuse, why } from './finish-company-founding.js';
import { recordedWithUs, sentFromHere } from './finish-company-handed-over.js';
import {
  type BuiltCreation,
  chainClock,
  type CreationRun,
  type FinishCompanyReach,
  isBuilt,
  LOOK_AGAIN_MS,
  type Press
} from './finish-company-run.js';
import { entryOwed, foundingSealed } from './finish-company-seal.js';
import { feesShownAs } from './hand-over-in-the-wallet.js';

const NO_ACCOUNT_YET = '00'.repeat(32);

const builtIn = ({ f }: { readonly f: Found }): BuiltCreation =>
  isBuilt(f.creation) ? f.creation : refuse('not-sent-yet');

/* Taken up after it was set aside: its account is known and its transactions were let go. */
const letGo = (f: Found): boolean => f.creation.deploy === null && f.creation.account !== undefined;

const accountIn = ({ f }: { readonly f: Found }): AccountAddress =>
  readAccountAddress(accountOfCreation(f.creation)) ?? refuse('not-sent-yet');

/** Whether the chain holds the account, as this wallet's own indexer answers now. */
const heldNow = async <K, I, U extends CreationUpdate>(run: CreationRun<K, I, U>, account: string): Promise<boolean> =>
  (await run.reach.chain.presence(account)).held;

/** 1. The account built and kept, recorded with our service, and its deploy sent. */
const accountSent = async <K, I, U extends CreationUpdate>(run: CreationRun<K, I, U>): Promise<void> => {
  const { reach, ctx, f } = run;
  const clock = await chainClock(reach, accountOfCreation(f.creation) ?? NO_ACCOUNT_YET);
  if (letGo(f)) {
    /* Never built again: a new deploy would make a second company at another address. */
    if (!clock.held) refuse('set-aside-not-there');
    if ((await pinCompany(ctx, f.label, accountIn(run), 'created')).of !== 'pinned') refuse('pinned-without-deploy');
    return;
  }
  if (!isBuilt(f.creation)) await creationBuilt(run, clock);
  const { account } = builtIn(run).deploy;
  if ((await pinCompany(ctx, f.label, account, 'created')).of !== 'pinned') refuse('pinned-without-deploy');
  if (clock.held) return recordedWithUs(run, builtIn(run), { onTheChain: true, carriedAgain: false });
  const carriedAgain = await carriedIfShort(run, builtIn(run), clock, null);
  const { deploy } = builtIn(run);
  const expect = await deployExpected(run, deploy.tx);
  await recordedWithUs(run, builtIn(run), { onTheChain: false, carriedAgain });
  const call = { kind: 'account-deploy' as const, contract: account, circuit: 'deploy', expect };
  await sentFromHere(run, deploy.tx, call, clock, () => heldNow(run, account));
  run.press.mayHaveGone = true;
};

/** The one later step the chain shows owed, sent as it is kept, or carried again first when it is short of life. */
const stepSent = async <K, I, U extends CreationUpdate>(run: CreationRun<K, I, U>, owed: number): Promise<void> => {
  const account = accountIn(run);
  const clock = await chainClock(run.reach, account);
  if (!letGo(run.f) && (await carriedIfShort(run, builtIn(run), clock, owed)))
    await recordedWithUs(run, builtIn(run), { onTheChain: true, carriedAgain: true });
  const expect = await stepExpected(run, account, owed);
  const call = { kind: 'creation-step' as const, contract: account, circuit: `step-${owed + 1}`, expect };
  const { tx } = letGo(run.f) ? await stepSigned(run, account, owed, clock) : builtIn(run).signed[owed - 1]!;
  await sentFromHere(run, tx, call, clock, async () => {
    const seen = await run.reach.chain.account(account);
    return seen !== null && seen.owed !== owed;
  });
};

/** 2. Every later step sent in its order, each only once the chain shows the one before it. */
const accountFinished = async <K, I, U extends CreationUpdate>(run: CreationRun<K, I, U>): Promise<void> => {
  const { reach, ctx } = run;
  const account = accountIn(run);
  let sent: number | null = null;
  for (;;) {
    const seen = await reach.chain.account(account);
    if (seen !== null && seen.owed === null) return entryOwed(run, account);
    if (seen !== null && seen.owed !== null && seen.owed !== sent) {
      await stepSent(run, seen.owed);
      sent = seen.owed;
    }
    await reach.pause(LOOK_AGAIN_MS, ctx.signal);
  }
};

function stepsOf<K, I, U extends CreationUpdate>(
  reach: FinishCompanyReach<K, I, U>,
  asked: string
): readonly ActionStep[] {
  let found: { readonly f: Found; readonly press: Press } | null = null;
  /* What every step stands on, worked out once per press from the saved keys and this wallet's words. */
  const over = (step: (run: CreationRun<K, I, U>) => Promise<void>) => async (ctx: StepContext) => {
    if (found === null) {
      const f = await foundingRead(ctx, asked);
      found = { f, press: { mayHaveGone: f.creation.recorded, newestUnrecorded: false } };
    }
    await step({ reach, ctx, ...found });
  };
  return [
    { title: { key: 'act.finish-company.step.send' }, run: over(accountSent) },
    { title: { key: 'act.finish-company.step.finish' }, run: over(accountFinished) },
    { title: { key: 'act.finish-company.step.seal' }, run: over(foundingSealed) }
  ];
}

export function finishCompanyAction<K, I, U extends CreationUpdate>(
  reach: FinishCompanyReach<K, I, U>
): ActionDefinition {
  const definition: ActionDefinition = {
    headline: 'act.finish-company.headline',
    shown: async (intent): Promise<readonly ShownLine[]> => [
      {
        key: 'act.finish-company.shown.company',
        values: { label: String(intent.fields['company'] ?? '') },
        from: 'page'
      },
      { key: 'act.finish-company.shown.company-check', from: 'action' },
      { key: 'act.finish-company.shown.what', from: 'action' },
      { key: 'act.finish-company.shown.transactions', from: 'action' },
      { key: feesShownAs('act.finish-company.shown.fees'), from: 'action' },
      { key: 'act.finish-company.shown.nothing-else', from: 'action' }
    ],
    checks: [
      { key: 'act.finish-company.check.drawn' },
      { key: 'act.finish-company.check.seat' },
      { key: 'act.finish-company.check.state' },
      { key: 'act.finish-company.check.deploy' },
      { key: 'act.finish-company.check.chain' }
    ],
    check: async (intent, held) => {
      const label = readCompanyLabel(intent.fields['company']);
      if (label === null) return why('not-a-label');
      if (held.wallet === undefined) return why('no-record');
      /* The pin is in the saved keys, which only the steps open: they refuse a pin that is not this wallet's creation. */
      if (!held.wallet.drewTheLabel(label)) return why('not-drawn-here');
      return null;
    },
    steps: (intent) => stepsOf(reach, intent.fields['company'] ?? '')
  };
  return Object.freeze(definition);
}
