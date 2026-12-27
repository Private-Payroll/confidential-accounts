/** How the company's service is asked beside its records: an answer read or thrown, invitations, a creation, a proven call and a fee. */
import { ANOTHER_REQUEST_HOLDS_IT } from 'vaults-core/core/another-request-holds-it.js';
import { accountPath } from 'vaults-core/midnight/account-paths.js';

import { type PathAsk, posted } from './person-asks.js';
import type { ServiceCall } from './records-source.js';

/** An answer read as an object of named fields, or null when it is not one. */
type Fields = Readonly<Record<string, unknown>> | null;
export const isFields = (answer: unknown): answer is Readonly<Record<string, unknown>> =>
  answer !== null && typeof answer === 'object';
export const fieldsOf = (answer: unknown): Fields => (isFields(answer) ? answer : null);

/** Whether an answer, or one result of it, says another request holds the contract and nothing was done. */
export const heldByAnother = (answer: unknown): boolean => fieldsOf(answer)?.['code'] === ANOTHER_REQUEST_HOLDS_IT.code;

/** Waits as long as a held answer says to before asking again. */
export const heldPause = (answer: unknown): Promise<void> => {
  const said = fieldsOf(answer)?.['retryAfterSeconds'];
  const seconds = typeof said === 'number' && said > 0 ? said : ANOTHER_REQUEST_HOLDS_IT.retryAfterSeconds;
  return new Promise((resolve) => setTimeout(resolve, seconds * 1000));
};

/**
 * The body of an answer the service gave with a 2xx status; any other answer thrown as the service's refusal, with its
 * status, whether it says nothing was sent, its code, and what it said and why it refused (`error`, `refused`).
 */
export const takenOrThrown = (answered: { readonly status: number; readonly body: unknown }): unknown => {
  if (answered.status >= 200 && answered.status < 300) return answered.body;
  const told = fieldsOf(answered.body);
  const said = told?.['error'];
  const why = typeof said === 'string' ? said : `the company's service answered ${answered.status}`;
  const marked = told?.['nothingWasSent'];
  const code = told?.['code'];
  const refused = told?.['refused'];
  throw Object.assign(new Error(why), {
    status: answered.status,
    body: answered.body,
    nothingWasSent: marked === true,
    ...(typeof code === 'string' ? { code } : {}),
    ...(typeof said === 'string' ? { error: said } : {}),
    ...(typeof refused === 'string' ? { refused } : {})
  });
};

/** Whether `method` is one of the three a device ever sends the service. */
export const isAMethod = (method: string): method is 'GET' | 'PUT' | 'POST' =>
  method === 'GET' || method === 'PUT' || method === 'POST';

/** A call made as a fetch over a send that answers with status and body: the body of a 2xx answer, any other thrown (`takenOrThrown`). */
export const serviceCallOf =
  (
    send: (
      path: string,
      init: { readonly method: 'GET' | 'PUT' | 'POST'; readonly body?: string }
    ) => Promise<{ readonly status: number; readonly body: unknown }>
  ): ServiceCall =>
  async (path, init) => {
    const method = (init?.method ?? 'GET').toUpperCase();
    if (!isAMethod(method)) throw new Error(`a ${method} is not a call this service takes`);
    return takenOrThrown(await send(path, { method, ...(typeof init?.body === 'string' ? { body: init.body } : {}) }));
  };

/** A call answered with the service's status and body, whatever the status. */
export type AnsweredCall = (
  method: 'GET' | 'PUT' | 'POST',
  path: string,
  body?: string
) => Promise<{ readonly status: number; readonly body: unknown }>;

/** The status and body a call was answered with. */
export type Answered = Awaited<ReturnType<AnsweredCall>>;

/**
 * An invitation, asked by whoever holds its link before they are a member, so with no view of the company to check
 * first. Each ask answers with the status and body the service gave, for the step to read.
 */
export interface InvitationSource {
  offer(invitation: string): Promise<Answered>;
  acceptPayee(invitation: string, body: unknown): Promise<Answered>;
  acceptSigner(invitation: string, body: unknown): Promise<Answered>;
  seatsNamed(invitation: string, body: unknown): Promise<Answered>;
  filedTo(invitation: string, body: unknown): Promise<Answered>;
}

const invitePath = (invitation: string, rest: string): string =>
  `/api/invites/${encodeURIComponent(invitation)}/${rest}`;

/** The invitations asked through `call`. */
export const invitationSource = (call: AnsweredCall): InvitationSource => {
  const post = (invitation: string, rest: string, body: unknown) =>
    call('POST', invitePath(invitation, rest), JSON.stringify(body));
  return Object.freeze<InvitationSource>({
    offer: (invitation) => call('GET', invitePath(invitation, 'offer')),
    acceptPayee: (invitation, body) => post(invitation, 'accept-payee', body),
    acceptSigner: (invitation, body) => post(invitation, 'accept-signer', body),
    seatsNamed: (invitation, body) => post(invitation, 'seats-named', body),
    filedTo: (invitation, body) => post(invitation, 'filed-to', body)
  });
};

/** A company being created, as the page that starts it asks: each ask answers as `call` does. */
export interface CreationAsks<R> {
  standing(company: string): Promise<R>;
  created(request: unknown): Promise<R>;
  /** What the wallet hands the page while it finishes this company: its creation to record, or one fee to pay; null for anything else. */
  itsOwn(company: string, path: string): 'record' | 'fee' | null;
}

const creationPath = (company: string): string => accountPath(company, '/creation');
const feePath = (company: string): string => accountPath(company, '/fee');

/** A company's creation, asked through `call`. */
export const creationAsks = <R>(call: PathAsk<R>): CreationAsks<R> =>
  Object.freeze<CreationAsks<R>>({
    standing: (company) => call(creationPath(company)),
    created: (request) => call('/api/accounts', posted(request)),
    itsOwn: (company, path) => (path === creationPath(company) ? 'record' : path === feePath(company) ? 'fee' : null)
  });

/** A creation's deploy and signed later steps, handed to our service to keep: it sends none of them. */
export interface CreationRecordSource {
  recorded(company: string, made: { readonly deploy: string; readonly inserts: readonly string[] }): Promise<Answered>;
}

/** The record of a creation asked through `call`. */
export const creationRecordSource = (call: AnsweredCall): CreationRecordSource =>
  Object.freeze<CreationRecordSource>({
    recorded: (company, made) => call('POST', creationPath(company), JSON.stringify(made))
  });

/** The fee our service adds to one finished transaction, for the company named. */
export interface FeeSource {
  fee(company: string, body: unknown): Promise<Answered>;
}

/** The fee route asked through `call`. */
export const feeSource = (call: AnsweredCall): FeeSource =>
  Object.freeze<FeeSource>({
    fee: (company, body) => call('POST', feePath(company), JSON.stringify(body))
  });

/** The changes of the super admins our service keeps for a company, and the signatures collected for them. */
export interface SuperAdminChangeSource {
  kept(company: string): Promise<Answered>;
}

/** The changes kept, asked through `call`. */
export const superAdminChangeSource = (call: AnsweredCall): SuperAdminChangeSource =>
  Object.freeze<SuperAdminChangeSource>({
    kept: (company) => call('GET', accountPath(company, '/committee-change/signatures'))
  });
