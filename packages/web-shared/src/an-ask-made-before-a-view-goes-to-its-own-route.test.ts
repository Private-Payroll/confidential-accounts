import { describe, expect, it } from 'vitest';

import { type AnsweredCall, invitationSource } from './records-source.js';

/** A call that keeps what it was asked and answers `answer`. */
const recorded = (answer: { status: number; body: unknown } = { status: 200, body: {} }) => {
  const calls: { readonly method: string; readonly path: string; readonly body?: string }[] = [];
  const call: AnsweredCall = async (method, path, body) => {
    calls.push({ method, path, ...(body === undefined ? {} : { body }) });
    return answer;
  };
  return { calls, call };
};

describe('AN INVITATION IS ASKED BY ITS OWN ROUTES, BEFORE ANY VIEW OF ITS COMPANY', () => {
  it('reads the offer and sends each acceptance, seat and lookup to the route that takes it, its id escaped', async () => {
    const { calls, call } = recorded();
    const asks = invitationSource(call);
    await asks.offer('inv/1');
    await asks.acceptPayee('inv_2', { a: 1 });
    await asks.acceptSigner('inv_2', { b: 2 });
    await asks.seat('inv_2', { c: 3 });
    await asks.seatsNamed('inv_2', { d: 4 });
    await asks.filedTo('inv_2', { e: 5 });
    /* RED WHEN: an ask goes to another route, another method, or sends its body other than as the route takes it. */
    expect(calls).toEqual([
      { method: 'GET', path: '/api/invites/inv%2F1/offer' },
      { method: 'POST', path: '/api/invites/inv_2/accept-payee', body: '{"a":1}' },
      { method: 'POST', path: '/api/invites/inv_2/accept-signer', body: '{"b":2}' },
      { method: 'POST', path: '/api/invites/inv_2/seat', body: '{"c":3}' },
      { method: 'POST', path: '/api/invites/inv_2/seats-named', body: '{"d":4}' },
      { method: 'POST', path: '/api/invites/inv_2/filed-to', body: '{"e":5}' }
    ]);
    /* RED WHEN: the seat's call is named to the gate by another path than the one the seat is sent on, so its move is never taken. */
    expect(asks.seatCall('inv_2')).toEqual({ path: calls[3]!.path });
  });
});
