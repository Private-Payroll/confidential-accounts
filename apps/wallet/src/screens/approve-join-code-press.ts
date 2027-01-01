/** The press that makes a join code: a payee's address is written down as the site's before the page has the code. */
import type { Identity } from 'midnight-identity/keys/derivation';
import type { Channel } from 'midnight-identity/profile/channel';
import { type JoinCode, joinCodeAnswerFor, JoinCodeRefused } from 'midnight-identity/profile/join-code';
import { type Profile, recordAddressShown } from 'midnight-identity/profile/model';
import type { JoinCodeRequest } from 'midnight-identity/profile/request';
import { useCallback, useState } from 'react';

import type { ReceivesAt } from '../accounts/derived.js';
import { type Giving, handOver, lineKept } from './approve-written-first.js';

export type JoinCodeStage =
  | { readonly of: 'ready' }
  | { readonly of: 'refused'; readonly says: string }
  /** `written` is whether the address given was written down; true where the code holds none. */
  | { readonly of: 'sent'; readonly at: number; readonly written: boolean };

/** What the code is made from. */
export interface JoinCodeMaking {
  readonly request: JoinCodeRequest;
  readonly identity: Identity;
  readonly channel: Channel | null;
  readonly receives: readonly ReceivesAt[];
  readonly ownPayslipKey: string | null;
  readonly ownReaderKey: string | null;
  readonly giving: Giving;
  readonly now: () => number;
}

/** The line a payee's code leaves: which site has which address. Null where the code holds no address of this wallet. */
function lineOf({ request, receives }: JoinCodeMaking, at: number): ((held: Profile) => Profile) | null {
  const { parts } = request;
  if (parts.kind !== 'payee') return null;
  const own = receives.find(({ address }) => address === parts.address);
  if (own === undefined) return null;
  const { origin, name, rdns } = request.requester;
  return (held) => recordAddressShown(held, { origin, name, rdns }, own.account, own.address, at);
}

/** Where the making of the code stands, and the press; `ready` is every check that its button waits for. */
export function useMakingTheCode(making: JoinCodeMaking, ready: boolean) {
  const [stage, setStage] = useState<JoinCodeStage>({ of: 'ready' });
  const make = useCallback((): void => {
    const { request, identity, channel, receives, ownPayslipKey, ownReaderKey, giving, now } = making;
    if (!ready || stage.of !== 'ready' || channel === null) return;
    const at = now();
    let answer: JoinCode;
    try {
      const addresses = receives.map(({ address }) => address);
      answer = joinCodeAnswerFor(identity, request, addresses, ownPayslipKey, ownReaderKey);
    } catch (e) {
      setStage({ of: 'refused', says: e instanceof JoinCodeRefused ? e.message : 'No code has been made.' });
      return;
    }
    const line = lineOf(making, at);
    giving.answerOnce(async () => {
      const written = line === null || channel.over() || (await lineKept(giving, line));
      const setSentAt = (): void => setStage({ of: 'sent', at, written });
      handOver({ setSentAt, setChannelState: giving.setChannelState }, channel, answer, at);
    });
  }, [making, ready, stage]);
  return { stage, make };
}
