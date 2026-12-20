/** The company's governed calls through a view of the company, so each write runs the view's check and each read is the view's. */
import { z } from 'zod';

import { SERVED, servedOr } from '../../../src/core/company-records-served.js';
import type { SealedProposal } from '../../../src/core/types.js';
import type { CompanyView } from './company-view.js';
import { type GovernedCallService, markedNothingSent, type RoundOnThePage } from './governed-call-on-device.js';
import type { ProposalAct, RecordWrite } from './records-source.js';
import type { AccountCallChainOnTheWire } from './vault-worker-client.js';

const roundOnThePage: z.ZodType<RoundOnThePage> = z.looseObject({
  id: z.string(),
  chainId: z.string(),
  status: z.string(),
  txRef: z.string().optional(),
  raisedAt: z.string().optional(),
  approvalCount: z.number().optional(),
  approvedHere: z.boolean().optional(),
  outrun: z.literal(true).optional(),
  summary: z.string().optional(),
  recordsAnchored: z.union([z.literal(true), z.string()]).optional()
});

const callState: z.ZodType<AccountCallChainOnTheWire & { readonly account: string }> = z.looseObject({
  blockHash: z.string(),
  accountState: z.string(),
  parameters: z.string(),
  account: z.string()
});

/** The service's answer read as `schema` reads it, refused with what was asked when it is not one. */
const servedAs = <T>(schema: z.ZodType<T>, body: unknown, what: string): T =>
  servedOr(schema, body, (cause) => new Error(`the service did not answer with ${what}`, { cause }));

/* In the wallet the view's call state is its own read of the chain, so a malformed one is never worded as the service's answer. */
const CALL_STATE_UNREAD = "the company's call state this view read is not one, so nothing was built from it";

/** The view the calls follow: the step's current one. */
export interface GovernedView {
  current(): Pick<CompanyView<unknown>, 'company' | 'account' | 'list' | 'write' | 'standing' | 'callState'>;
}

/** The proposals the view listed, refused when the service's answer is not a list of them. */
export const proposalsServed = (listed: unknown): SealedProposal[] =>
  servedAs(SERVED.proposals, listed, "the company's proposals");

/** The governed calls of the company `held` views, writing through it. */
export const governedCallServiceThrough = (held: GovernedView): GovernedCallService => {
  /* The service's answer to a proposal's route, as that route answers it: the proposal as the page shows it. */
  const written = (w: RecordWrite): Promise<RoundOnThePage> =>
    markedNothingSent(async () =>
      servedAs(roundOnThePage, (await held.current().write([w]))[0], 'a proposal as the page shows it')
    );
  const step = (act: ProposalAct) => (id: string, body: unknown) => written({ to: 'proposal', id, act, body });
  const ours = (accountId: string): void => {
    if (accountId !== held.current().company)
      throw new Error(
        `this company's proposals were asked about another company (${accountId}); nothing was read or sent.`
      );
  };
  return {
    callState: async (accountId) => {
      ours(accountId);
      return servedOr(callState, await held.current().callState(), (cause) => new Error(CALL_STATE_UNREAD, { cause }));
    },
    standing: async (id) =>
      servedAs(roundOnThePage, await held.current().standing(id), 'a proposal as the page shows it'),
    send: step('send'),
    approve: step('approve'),
    cancel: step('cancel'),
    carry: step('carry'),
    charge: step('charge'),
    closed: step('closed'),
    file: async (accountId, body) => {
      ours(accountId);
      return written({ to: 'proposal-filed', body });
    },
    sealedProposals: async (accountId) => {
      ours(accountId);
      return proposalsServed(await held.current().list('proposals'));
    },
    sealedAccount: async (accountId) => {
      ours(accountId);
      return servedAs(SERVED.account, await held.current().account(), "the company's account");
    }
  };
};
