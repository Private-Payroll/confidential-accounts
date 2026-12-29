/** A recovery of the company's records, raised, approved and carried out from the person's own wallet alone. */
import type { Identity, Secret } from 'midnight-identity/keys/derivation';
import { type AccountAddress, type CompanyLabel, readAccountAddress } from 'midnight-identity/profile/company-label';
import type { AccountHoldersRead } from 'midnight-identity/profile/records-key';
import type { ActIntent } from 'midnight-identity/profile/request';
import { type Hex, HEX64 } from 'vaults-core/core/crypto.js';
import { messageOf } from 'vaults-core/core/what-was-thrown.js';
import { type ProposalFile, standingNow } from 'vaults-web-shared/governance-from-the-chain.js';
import type { RoundOnChain, SignerMaterial } from 'vaults-web-shared/governed-call-builder.js';
import { signerMaterialOf } from 'vaults-web-shared/private-state.js';
import { ApprovalNotOwed } from 'vaults-web-shared/proposal-approved-on-device.js';
import {
  approveRecoveryHere,
  carryOutRecoveryHere,
  raisedHere,
  raiseRecoveryHere,
  type RecoveryDoors,
  RecoveryNotCarriedOut,
  RecoveryWindowNotRead
} from 'vaults-web-shared/records-recovered-here.js';
import { recoveryFileOf, type RecoveryParts, recoveryPartsOf } from 'vaults-web-shared/recovery-file.js';
import type {
  CheckedHeadsStore,
  HeadersKeptStore,
  RecoveryWindowsKeptStore
} from 'vaults-web-shared/tree-kept-here.js';
import type { VaultBuilderClient } from 'vaults-web-shared/vault-worker-client.js';

import { alwaysPaysOwnFees } from '../accounts/own-fees.js';
import { FeeRefused } from '../chain/paid-from-own-dust.js';
import { type Handed, type OwnWalletDoors, sentFromTheOwnWallet } from '../chain/sent-straight-to-the-chain.js';
import { companyAnchorsOnChain } from '../chain/view-doors.js';
import { type CompanyChain, companyKeyOf } from './company-reach.js';
import { companyReachHead, seatOfThePin } from './company-reach-head.js';
import {
  type ActionDefinition,
  type ActionStep,
  codeOfError,
  type Held,
  type ShownLine,
  type StepContext,
  StepRefused,
  type Words
} from './definition.js';
import { feesOf } from './hand-over-in-the-wallet.js';
import { ActionStopped } from './run.js';

/** What a recovery asks of this wallet: the chain, its builder, the heads it kept, and the person's own wallet to pay. */
export interface RecoveryReach {
  readonly chain: () => CompanyChain;
  readonly builder: () => VaultBuilderClient;
  /** What the wallet of the act keeps of the company's record tree; before there is an act, the open wallet's, its headers sealed. */
  readonly kept: (act?: { readonly secret: Secret; readonly companyKey: Hex }) => {
    readonly checked: CheckedHeadsStore;
    readonly headers: HeadersKeptStore;
    readonly windows: RecoveryWindowsKeptStore;
  };
  readonly ownWallet: (identity: Identity, account: number) => OwnWalletDoors;
  readonly now: () => number;
  readonly pause: (ms: number, signal: AbortSignal) => Promise<void>;
  /** How often, and for how long, the chain is watched for a call sent. */
  readonly watch?: { readonly everyMs?: number; readonly withinMs?: number };
}

/** The company, this seat and who holds the account, read from the chain and this wallet's saved keys alone. */
interface ChainOnlyReach {
  readonly accountId: string;
  readonly label: CompanyLabel;
  readonly account: AccountAddress;
  readonly material: SignerMaterial;
  readonly holders: () => Promise<AccountHoldersRead>;
  readonly builder: VaultBuilderClient;
  readonly chain: CompanyChain;
}

const why = (key: string, values?: Readonly<Record<string, string | number>>): Words => ({
  key: `act.recovery.why.${key}`,
  ...(values === undefined ? {} : { values })
});
const said = (e: unknown): string => messageOf(e).replace(/\.\s*$/u, '');

/** The company and this seat, from the chain and the saved keys only: the label pinned to the page's account, the
 * seat one this wallet's words make and the account holds now; refused, with words, otherwise. */
async function chainOnlyReachFor(ctx: StepContext, reach: RecoveryReach): Promise<ChainOnlyReach> {
  const refuse = (key: string): never => {
    throw new StepRefused(why(key));
  };
  const chain = reach.chain();
  const builder = reach.builder();
  const read = async (label: CompanyLabel, account: AccountAddress): Promise<AccountHoldersRead> => {
    const now = await chain.holders(account, label);
    if ('key' in now) throw new StepRefused(now);
    return now;
  };
  const head = await companyReachHead(ctx, refuse, {
    seats: async (l, a) => (await read(l, a)).seats,
    leafOf: async (p) =>
      (await builder.ownSeat({ signingSecret: p.signingSecret, blinding: p.blinding, scope: p.scope })).toLowerCase(),
    chain
  });
  const { accountId, label, account } = head;
  const seat = head.keyring.open().read().accounts[accountId] ?? refuse('no-seat');
  const scope = typeof seat.scope === 'string' && HEX64.test(seat.scope) ? (seat.scope as Hex) : refuse('no-seat');
  const holders = (): Promise<AccountHoldersRead> => read(label, account);
  const held = await holders();
  await seatOfThePin(ctx.held.identity, head, { ...seat, scope }, refuse);
  const material: SignerMaterial = signerMaterialOf({ ...seat, scope });
  const leaf = (await builder.ownSeat(material)).toLowerCase();
  if (!held.seats.some((s) => s.toLowerCase() === leaf)) refuse('seat-not-held');
  return { accountId, label, account, material, holders, builder, chain };
}

/** The approvals a recovery is carried out at, as the account counts them: the higher of its hold, its threshold and its seat bar. */
const neededFor = (round: RoundOnChain, held: AccountHoldersRead): number =>
  Math.max(round.needed ?? 0, held.approvals, held.seatBar);

/** What one window of a recovery carries from step to step. */
interface Recovering {
  r: ChainOnlyReach | null;
  file: ProposalFile | null;
}

/** The fields a recovery's file is handed in; `proposal` is its identity on the chain. */
export const FILE_FIELDS = [
  'proposal',
  'salt',
  'latest',
  'lastRecovery',
  'batch',
  'resumesFrom',
  'root',
  'seq',
  'raisedAt'
] as const;
const DIGITS = /^(?:0|[1-9][0-9]{0,15})$/u;

/** A recovery's file made again from the parts the page handed in, or null when a part is missing or not one. */
const fileFrom = (intent: ActIntent): ProposalFile | null => {
  const f = intent.fields;
  if (FILE_FIELDS.some((k) => f[k] === undefined || f[k] === '')) return null;
  if (
    !['proposal', 'salt', 'lastRecovery', 'batch', 'resumesFrom', 'root'].every((k) => HEX64.test(f[k]!)) ||
    !DIGITS.test(f['seq']!) ||
    !DIGITS.test(f['latest']!) ||
    !DIGITS.test(f['raisedAt']!)
  )
    return null;
  return recoveryFileOf({
    company: f['record']!,
    account: f['account']!,
    chainId: f['proposal']!,
    salt: f['salt']!,
    latest: f['latest']!,
    lastRecovery: f['lastRecovery']!,
    batch: f['batch']!,
    resumesFrom: { seq: Number(f['seq']), head: f['resumesFrom']!, root: f['root']! },
    raisedAt: f['raisedAt']!
  });
};

/** The recovery's doors for one call held to `circuit`, sent straight to the chain from the person's own wallet; the
 * action is told when it leaves, so a stop after it says it may be on the chain. */
function doorsFor(
  ctx: StepContext,
  r: ChainOnlyReach,
  reach: RecoveryReach,
  circuit: string,
  handed: Handed
): RecoveryDoors {
  const account = ctx.held.account;
  const kept = reach.kept({ secret: ctx.held.secret, companyKey: companyKeyOf(ctx, r.label, r.account) });
  return {
    accountId: r.accountId,
    account: r.account,
    material: r.material,
    indexer: r.chain.indexer,
    builder: r.builder,
    onChain: () => companyAnchorsOnChain(r.builder, r.account, r.chain.indexer),
    checked: kept.checked,
    headers: kept.headers,
    window: () => kept.windows.read(r.accountId),
    send: {
      ownWallet: {
        send: async (tx: string) => {
          if (account === undefined) throw new StepRefused(why('no-account'));
          await ctx.keyring?.noted?.();
          const own = reach.ownWallet(ctx.held.identity, account);
          const fee = feesOf(ctx, r.accountId);
          try {
            /* Our service is asked for the fee first; the person said yes to paying it themselves in the window. */
            await sentFromTheOwnWallet(
              own,
              tx,
              { kind: 'account-call', contract: r.account, circuit },
              reach.now,
              () => !ctx.signal.aborted,
              handed,
              {
                handedOver: () => ctx.sentByTheWallet?.(),
                ...fee,
                ownWalletChosen: fee.ownWalletChosen === true || fee.sponsor === undefined,
                offer: async () => true
              }
            );
          } finally {
            /* The send's outcome stands whatever stopping the wallet answers. */
            await own.stop?.().catch(() => undefined);
          }
        },
        /* The person chose this in the window, under the passkey: it is never asked again. */
        chosen: async () => true
      }
    },
    watch: { sleep: (ms: number) => reach.pause(ms, ctx.signal), ...reach.watch },
    now: () => new Date(reach.now())
  };
}

/** A recovery's step that failed, as the words the window shows: refused before anything was sent, or perhaps sent. */
const refusedAs = (e: unknown, handed: Handed, notDone: string): never => {
  if (e instanceof StepRefused || e instanceof ActionStopped) throw e;
  const code = codeOfError(e);
  if (handed.noDust === true && !handed.over) throw new StepRefused(why('no-dust'), code);
  if (e instanceof RecoveryNotCarriedOut) throw new StepRefused(why('still-open', { says: said(e) }), code);
  if (e instanceof RecoveryWindowNotRead) throw new StepRefused(why('window-unread', { says: said(e) }), code);
  throw new StepRefused(
    why(handed.over && !(e instanceof FeeRefused) ? 'may-be-sent' : notDone, { says: said(e) }),
    code
  );
};

/** The parts of the recovery's file, all public, so the page can make the file again to save and hand on. */
const partsTold = (file: ProposalFile): Record<string, string | number> => {
  const p: RecoveryParts = recoveryPartsOf(file);
  return {
    proposal: p.chainId,
    salt: p.salt,
    latest: p.latest,
    lastRecovery: p.lastRecovery,
    batch: p.batch,
    resumesFrom: p.resumesFrom.head,
    root: p.resumesFrom.root,
    seq: p.resumesFrom.seq,
    raisedAt: p.raisedAt
  };
};

const seatStep = (reach: RecoveryReach, here: Recovering, title: Words): ActionStep => ({
  title,
  run: async (ctx) => {
    if (ctx.held.account === undefined) throw new StepRefused(why('no-account'));
    here.r = await chainOnlyReachFor(ctx, reach);
  }
});

/** Carries the recovery out once the chain counts its approvals, or says it waits; one the chain does not hold open,
 * outrun or expired is refused before anything is built. After an approval, only the raising seat carries it out. */
const carryStep = (
  reach: RecoveryReach,
  here: Recovering,
  title: Words,
  told: () => Record<string, string | number>,
  afterApproval = false
): ActionStep => ({
  title,
  run: async (ctx) => {
    const r = here.r!;
    const file = here.file;
    if (file === null) throw new StepRefused(why('not-a-recovery'));
    const handed: Handed = { over: false };
    const doors = doorsFor(ctx, r, reach, 'recoverAnchor', handed);
    const round = await standingNow(doors, file.chainId);
    if (round.held === 'never') throw new StepRefused(why('not-raised'));
    if (round.held !== 'open') throw new StepRefused(why('closed'));
    /* The account refuses a change raised before the latest removal, or past its deadline: either would only spend a fee. */
    if (round.outrun === true) throw new StepRefused(why('outrun'));
    if (round.expired === true) throw new StepRefused(why('expired'));
    const needed = neededFor(round, await r.holders());
    const count = { approvals: round.approvals, needed, ...told() };
    if (round.approvals < needed) {
      ctx.tell({ state: 'waiting-for-approvals', ...count });
      return 'needs-approvals';
    }
    if (afterApproval && !(await raisedHere(doors, file))) {
      ctx.tell(count);
      return 'waits-for-signer';
    }
    try {
      await carryOutRecoveryHere(doors, file, { withoutTheService: true });
    } catch (e) {
      refusedAs(e, handed, 'not-carried');
    }
    ctx.tell({ state: 'carried-out', ...count });
    return 'done';
  }
});

/** The lines every recovery window shows: the two choices the passkey approves, and that nothing else is sent. */
const choicesShown = (): ShownLine[] => [
  { key: 'act.recovery.shown.without-the-service', from: 'action' },
  { key: `act.recovery.shown.own-wallet${alwaysPaysOwnFees() ? '-own-dust' : ''}`, from: 'action' },
  { key: 'act.recovery.shown.carry', from: 'action' },
  { key: 'act.recovery.shown.nothing-else', from: 'action' }
];

/** The lines a recovery opened from its file shows, from the parts the page handed in. */
const fileShown = (intent: ActIntent): ShownLine[] => {
  const latest = Number(intent.fields['latest'] ?? '');
  return [
    {
      key: 'act.recovery.shown.file',
      values: { proposal: intent.fields['proposal'] ?? '', seq: intent.fields['seq'] ?? '' },
      from: 'page'
    },
    {
      key: 'act.recovery.shown.until',
      values: { until: Number.isSafeInteger(latest) ? new Date(latest * 1000).toISOString() : '' },
      from: 'page'
    }
  ];
};

const STEPS = ['raise', 'carry'] as const;

/** What a recovery checks after the passkey, in every window it runs in. */
const RECOVERY_CHECKS: readonly Words[] = Object.freeze([
  { key: 'act.recovery.check.seat' },
  { key: 'act.recovery.check.standing' },
  { key: 'act.recovery.check.fee-only' }
]);

/** How many batches the recovery gives up, read before the passkey: the anchors the chain holds after the one it
 * resumes from, none of them checked here; said as unread when they cannot be read. */
async function givenUpShown(reach: RecoveryReach | undefined, intent: ActIntent): Promise<ShownLine> {
  const unread: ShownLine = { key: 'act.recovery.shown.given-up-unread', from: 'wallet' };
  const account = readAccountAddress(intent.fields['account']);
  const record = intent.fields['record'];
  if (reach === undefined || account === null || record === undefined || record === '') return unread;
  try {
    let from: { readonly head: string; readonly seq: number };
    if (intent.fields['step'] === 'raise') {
      const kept = await reach.kept().checked.read(record);
      if (kept === null) return unread;
      from = { head: kept.latest.head, seq: kept.latest.seq };
    } else {
      const head = intent.fields['resumesFrom'];
      const seq = Number(intent.fields['seq']);
      if (head === undefined || !HEX64.test(head) || !Number.isSafeInteger(seq)) return unread;
      from = { head, seq };
    }
    const { landed } = await companyAnchorsOnChain(reach.builder(), account, reach.chain().indexer);
    const at = landed.findIndex((l) => l.head.toLowerCase() === from.head.toLowerCase());
    if (at < 0) return unread;
    return {
      key: 'act.recovery.shown.given-up',
      values: { count: landed.length - 1 - at, seq: from.seq },
      from: 'wallet'
    };
  } catch {
    return unread;
  }
}

/** Refused before the window opens: no wallet account to pay the fee, a step this action does not take, or a file not whole. */
const checkOf = (intent: ActIntent, held: Pick<Held, 'account'>): Words | null => {
  const step = intent.fields['step'] ?? '';
  if (!(STEPS as readonly string[]).includes(step) || !DIGITS.test(intent.fields['latest'] ?? ''))
    return why('not-a-recovery');
  if (step === 'carry' && fileFrom(intent) === null) return why('not-a-recovery');
  if (held.account === undefined) return why('no-account');
  return null;
};

/** The recovery action: raise one, resuming from the last head this device checked and carried out before `latest`
 * (seconds), or carry one out from its file; the outcome is where the chain says it stands, and its file's parts. */
export function recoveryAction(reach: RecoveryReach): ActionDefinition {
  return Object.freeze({
    headline: 'act.recovery.headline',
    shown: async (intent: ActIntent): Promise<readonly ShownLine[]> => [
      ...(intent.fields['step'] === 'raise'
        ? [
            { key: 'act.recovery.shown.raise', from: 'action' as const },
            {
              key: 'act.recovery.shown.until',
              values: { until: new Date(Number(intent.fields['latest'] ?? 0) * 1000).toISOString() },
              from: 'page' as const
            }
          ]
        : fileShown(intent)),
      await givenUpShown(reach, intent),
      ...choicesShown()
    ],
    checks: RECOVERY_CHECKS,
    check: async (intent, held) => checkOf(intent, held),
    steps: (intent) => {
      const here: Recovering = { r: null, file: intent.fields['step'] === 'carry' ? fileFrom(intent) : null };
      const told = () => (here.file === null ? {} : partsTold(here.file));
      const seat = seatStep(reach, here, { key: 'act.recovery.step.seat' });
      const carry = carryStep(reach, here, { key: 'act.recovery.step.carry' }, told);
      if (intent.fields['step'] !== 'raise') return [seat, carry];
      const raise: ActionStep = {
        title: { key: 'act.recovery.step.raise' },
        run: async (ctx) => {
          const handed: Handed = { over: false };
          try {
            const { file } = await raiseRecoveryHere(doorsFor(ctx, here.r!, reach, 'propose', handed), {
              latest: new Date(Number(intent.fields['latest']) * 1000),
              withoutTheService: true
            });
            here.file = file;
          } catch (e) {
            refusedAs(e, handed, 'not-raised-here');
          }
          /* Told now, so the page keeps the file's salt even when carrying it out is refused: nothing else holds it. */
          ctx.tell(partsTold(here.file!));
        }
      };
      return [seat, raise, carry];
    }
  } satisfies ActionDefinition);
}

/** The recovery kind of the one approval: the file the page hands in parts, approved from this seat unless already
 * counted, and carried out in the same window by the raising seat once the chain counts every approval it needs. */
export function recoveryKind(reach: RecoveryReach | undefined) {
  return Object.freeze({
    chainOnly: true as const,
    fields: FILE_FIELDS,
    checks: RECOVERY_CHECKS,
    shown: async (intent: ActIntent): Promise<readonly ShownLine[]> => [
      ...fileShown(intent),
      await givenUpShown(reach, intent),
      ...choicesShown()
    ],
    check: (intent: ActIntent): Words | null => (fileFrom(intent) === null ? why('not-a-recovery') : null),
    steps: (intent: ActIntent): readonly ActionStep[] => {
      if (reach === undefined) {
        return [
          {
            title: { key: 'act.recovery.step.seat' },
            run: async () => {
              throw new StepRefused(why('no-own-wallet'));
            }
          }
        ];
      }
      const here: Recovering = { r: null, file: fileFrom(intent) };
      const approve: ActionStep = {
        title: { key: 'act.recovery.step.approve' },
        run: async (ctx) => {
          if (here.file === null) throw new StepRefused(why('not-a-recovery'));
          const handed: Handed = { over: false };
          const doors = doorsFor(ctx, here.r!, reach, 'approve', handed);
          /* A recovery the chain already counts at its bar is carried out, never approved again: an approval then pays a fee for nothing. */
          const round = await standingNow(doors, here.file.chainId);
          /* An approval of a recovery a removal outran can never be carried out: it would only spend a fee. */
          if (round.held === 'open' && round.outrun === true) throw new StepRefused(why('outrun'));
          if (round.held === 'open' && round.expired === true) throw new StepRefused(why('expired'));
          if (round.held === 'open' && round.approvals >= neededFor(round, await here.r!.holders()))
            return 'not-needed';
          try {
            await approveRecoveryHere(doors, here.file, { withoutTheService: true });
          } catch (e) {
            if (!(e instanceof ApprovalNotOwed && e.why === 'counted')) refusedAs(e, handed, 'not-approved');
            return 'not-needed';
          }
          return 'done';
        }
      };
      return [
        seatStep(reach, here, { key: 'act.recovery.step.seat' }),
        approve,
        carryStep(reach, here, { key: 'act.recovery.step.carry' }, () => ({}), true)
      ];
    }
  });
}
