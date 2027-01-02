/** Where a finished call goes in the wallet, and who pays its fee: decided once here for every step of every action. */
import { FEE_SPONSORED, listsRoute } from 'midnight-identity/profile/act-intents';
import { intentShapeOf } from 'midnight-identity/profile/act-shape';
import { OUR_SERVICE, serviceAddressRefusal } from 'vaults-core/midnight/company-service-record.js';
import type { FeeKind } from 'vaults-core/wiring/paid-for-kinds.js';
import type { CallKept, ChainCall, HandOver, ShownAlready } from 'vaults-web-shared/hand-over.js';
import { type Answered, takenOrThrown } from 'vaults-web-shared/service-asks.js';

import { alwaysPaysOwnFees } from '../accounts/own-fees.js';
import { dustFromSpecks, exactSpecks } from '../chain/amount.js';
import { fieldOf } from '../chain/fields-read-off-unknown-values.js';
import { type FeeAndSubmit, type Handed, straightFromTheOwnWallet } from '../chain/sent-straight-to-the-chain.js';
import { toTheCompanysService } from '../chain/sent-to-the-companys-service.js';
import type { CompanyChain } from './company-reach.js';
import type { ServiceRead } from './company-service-read.js';
import type { StepContext, Words } from './definition.js';
import { type FellBack, fellBackLine } from './fall-back-line.js';

/**
 * The person asked in the action's window whether their own DUST pays a fee, shown `lines`. On their yes the company is
 * read again (`ready`) before anything leaves, since the answer may come minutes after it was read.
 */
export const ownFeeConfirmed = async (
  ctx: Partial<Pick<StepContext, 'confirmFee'>>,
  lines: readonly Words[],
  ready: () => Promise<void>,
  fee?: bigint
): Promise<boolean> => {
  if ((await ctx.confirmFee?.(lines, fee)) !== true) return false;
  /* The fee confirmed, maybe minutes after the company was read: it is read again before the call leaves. */
  await ready();
  return true;
};

/** What the person is shown when their own DUST is offered for a call's fee: what the sponsorship said, if it refused, and the fee. */
export const ownFeeOfferLines = (fee: bigint, sponsorSaid: string | null): readonly Words[] => [
  ...(sponsorSaid === null ? [] : [{ key: 'act.fee.sponsor-said', values: { says: sponsorSaid } }]),
  { key: 'act.fee.own-offer', values: { fee: dustFromSpecks(fee), specks: exactSpecks(fee) } }
];

/** What a window says of who pays its fees: `key`, unless the person chose to always pay them, which has one line of its own. */
export const feesShownAs = (key: string): string => (alwaysPaysOwnFees() ? 'act.fee.you-pay' : key);

const isDeposit = (call: ChainCall): boolean => call.kind === 'deposit' || call.kind === 'public-deposit';

/**
 * Where every call an action finishes goes, by the company's choice of service, never the page's: from the person's own
 * wallet, or through the service the company hosts itself. Our service sends nothing.
 */
export function handOverFor(
  ctx: Pick<StepContext, 'held' | 'signal'> &
    Pick<StepContext, 'sendStraight'> &
    Partial<Pick<StepContext, 'show' | 'confirmFee'>>,
  chain: Pick<CompanyChain, 'ownWallet' | 'ownServiceSend'>,
  service: ServiceRead = { choice: OUR_SERVICE },
  sponsor?: FeeAndSubmit['sponsor'],
  ownWalletChosen = false
): HandOver {
  const account = ctx.held.account;
  const own = chain.ownWallet;
  const fell = new Set<FellBack>();
  const note = (why: FellBack): void => {
    fell.add(why);
    const key = fellBackLine(fell);
    if (key !== undefined) ctx.show?.({ key });
  };
  /* Each call has its own mark of whether it was handed over, so one refused before its hand-over undoes its own fee. */
  const sent = (submit?: FeeAndSubmit['submit']) =>
    account === undefined || own === undefined
      ? undefined
      : async (tx: string, call: ChainCall, kept?: CallKept, shown?: ShownAlready): Promise<void> => {
          /* Through the runner's door: the company is read again before anybody is asked to pay and before the call leaves. */
          await ctx.sendStraight(
            (door) =>
              straightFromTheOwnWallet(
                () => own(ctx.held.identity, account),
                () => !ctx.signal.aborted,
                { over: false },
                {
                  ...(sponsor === undefined ? {} : { sponsor }),
                  ...(submit === undefined ? {} : { submit }),
                  ownDustPaid: () => note('own-dust'),
                  unreached: () => note('unreached'),
                  ready: door.ready,
                  handedOver: door.handedOver,
                  ...(door.refusedForGood === undefined ? {} : { refusedForGood: door.refusedForGood }),
                  ...(door.wentBefore === undefined ? {} : { wentBefore: door.wentBefore }),
                  ownWalletChosen,
                  offer: (fee, sponsorSaid) => ownFeeConfirmed(ctx, ownFeeOfferLines(fee, sponsorSaid), door.ready, fee)
                }
              )(tx, call, kept, shown),
            /* Money goes only into a vault the account adopts when the company is read again. */
            isDeposit(call) ? [{ vault: call.contract }] : [],
            [{ circuit: call.circuit, contract: call.contract }],
            'when-it-asks'
          );
        };
  const choice = 'unread' in service ? null : service.choice;
  if (choice !== null && choice.service === 'own') {
    const bad = serviceAddressRefusal(choice.at);
    if (bad !== null)
      return Object.freeze({ path: 'company-service' as const, at: choice.at, refused: `${bad}. Nothing was sent.` });
    const toChain = sent(toTheCompanysService(choice.at, chain.ownServiceSend));
    return Object.freeze({
      path: 'company-service' as const,
      at: choice.at,
      ...(toChain === undefined ? {} : { toChain })
    });
  }
  const straight = sent();
  const toChain =
    straight === undefined || choice !== null
      ? straight
      : async (tx: string, call: ChainCall, kept?: CallKept, shown?: ShownAlready) => {
          note('unread');
          await straight(tx, call, kept, shown);
        };
  return Object.freeze({ path: 'chain' as const, ...(toChain === undefined ? {} : { toChain }) });
}

/** How a person who is no member yet shows they may have a seat's fee paid: the invitation, and what accepts it. */
export interface InvitedToASeat {
  readonly id: string;
  readonly acceptance: string;
}

/** One request for a fee, its kind one the service knows. */
const asked = (tx: string, kind: FeeKind, invitation?: InvitedToASeat) =>
  invitation === undefined ? { tx, kind } : { tx, kind: 'seat' as const, invitation };

const answeredWithATransaction = (answered: Answered): string => {
  const said = takenOrThrown(answered);
  const tx: unknown = typeof said === 'object' && said !== null ? Reflect.get(said, 'tx') : undefined;
  if (typeof tx !== 'string' || tx.length === 0) throw new Error('the fee payer handed back no transaction');
  return tx;
};

/**
 * Who is asked to pay a step's fees before the person's own DUST is offered: our service's fee route, for the company
 * named. None where the action's own list does not carry that route, so asking it never stops the window.
 */
export const feePayerOf = (
  ctx: Pick<StepContext, 'fees'> & { readonly intent: Pick<StepContext['intent'], 'name'> },
  company: string,
  invitation?: InvitedToASeat
): FeeAndSubmit['sponsor'] => {
  const { fees } = ctx;
  const shape = intentShapeOf(ctx.intent.name);
  if (fees === undefined || shape === undefined || !listsRoute(shape, FEE_SPONSORED)) return undefined;
  return async (tx, call) => ({
    tx: answeredWithATransaction(await fees.fee(company, asked(tx, call.kind, invitation)))
  });
};

/**
 * How a step's fees are paid, for the company named: the one place a payer, or a person's own choice to pay, is taken
 * from, whoever then sends.
 */
export const feesOf = (
  ctx: Parameters<typeof feePayerOf>[0] & Pick<StepContext, 'paysOwnFees'>,
  company: string,
  invitation?: InvitedToASeat
): Pick<FeeAndSubmit, 'sponsor' | 'ownWalletChosen'> => {
  const sponsor = feePayerOf(ctx, company, invitation);
  return {
    ...(sponsor === undefined ? {} : { sponsor }),
    ...(ctx.paysOwnFees === true ? { ownWalletChosen: true } : {})
  };
};

/** What a step's hand-over is made for; `service` left out where the step cannot read the company's choice of one. */
export interface StepHandedOver {
  readonly company: string;
  readonly chain: Parameters<typeof handOverFor>[1];
  readonly service?: ServiceRead;
  readonly invitation?: InvitedToASeat;
}

/** Where every call of a step goes and who pays for it: the one way a step gets its hand-over. */
export const handOverOfAStep = (
  ctx: Parameters<typeof handOverFor>[0] & Parameters<typeof feesOf>[0],
  step: StepHandedOver
): HandOver => {
  const { sponsor, ownWalletChosen } = feesOf(ctx, step.company, step.invitation);
  return handOverFor(ctx, step.chain, step.service, sponsor, ownWalletChosen);
};

/**
 * The hand-over with `handed.over` set the moment a call may have reached the network: once the wallet sends it,
 * or once it fails anywhere but before the network was handed it.
 */
export const handOverMarked = (over: HandOver, handed: Handed): HandOver => {
  const { toChain } = over;
  if (toChain === undefined) return over;
  const mark = (): void => {
    handed.over = true;
  };
  return Object.freeze({
    ...over,
    toChain: async (tx: string, call: ChainCall, kept?: CallKept, shown?: ShownAlready): Promise<void> => {
      try {
        await toChain(tx, call, kept, shown);
      } catch (e) {
        if (fieldOf(e, 'nothingWasSent') !== true && fieldOf(e, 'thisSendNotSent') !== true) mark();
        throw e;
      }
      mark();
    }
  });
};

/** Whether an action's own call has been handed over to be sent, so a refusal after it is never said as nothing sent. */
export type { Handed } from '../chain/sent-straight-to-the-chain.js';
