/** What a person whose wallet has no way back is told where money is about to come. It refuses nothing and tells the page nothing. */
import type { AccountAddress, CompanyLabel } from 'midnight-identity/profile/company-label';
import { readAccountAddress, readCompanyLabel } from 'midnight-identity/profile/company-label';
import type { ActRequest, Ask } from 'midnight-identity/profile/request';
import type { ReactNode } from 'react';
import { useState } from 'react';
import { Button, useText } from 'vaults-ui';
import { oneIsEnough, oneKeyIn, SUPER_ADMINS_ARE_HELD_TO_THEIR_NUMBER, withoutOne } from 'vaults-web-shared/one-key.js';

import { canComeBack, useWaysBack } from '../accounts/can-come-back.js';
import { ORIGIN } from '../page-origin.js';
import { wordsHref } from '../routes.js';
import { type CompanyCheck, type LabelReader, useCompanyCheck } from '../screens/company-on-chain.js';
import { StatusAlert } from './status.js';

const PAYEE_ACTS: readonly string[] = ['join-by-code', 'claim-by-address'];
const DEPOSIT_ACTS: readonly string[] = ['private-deposit', 'public-deposit'];

/** What the notice says: whose money it is, and whether the vault could still be approved for without this wallet. */
type About = 'payee' | 'deposit' | 'deposit-maybe' | 'deposit-checking' | 'deposit-not-known';

const isDeposit = (request: Ask): request is ActRequest =>
  request.kind === 'act' && DEPOSIT_ACTS.includes(request.intent.name);

/** Whether an ask is one that money comes by, whose window has its own notice of a wallet with no way back. */
export const bringsMoney = (request: Ask): boolean =>
  request.kind === 'act' && [...PAYEE_ACTS, ...DEPOSIT_ACTS].includes(request.intent.name);

/** What the account says of the vault a deposit goes into: null while nothing of it was read. */
const readOf = (request: ActRequest, check: CompanyCheck) =>
  check.of === 'carries' && check.seats !== undefined && check.governance
    ? { seats: check.seats, asks: check.governance, vault: request.intent.fields['vault'] ?? '' }
    : null;

function aboutOf(request: Ask, check: CompanyCheck): About | null {
  if (request.kind === 'act' && PAYEE_ACTS.includes(request.intent.name)) return 'payee';
  if (!isDeposit(request)) return null;
  if (check.of === 'checking') return 'deposit-checking';
  const read = readOf(request, check);
  if (read === null) return 'deposit-not-known';
  const left = withoutOne(read.asks, read.vault, read.seats.seats.length);
  if (left === 'enough') return null;
  return left === 'short' ? 'deposit' : 'deposit-maybe';
}

export interface BeforeMoney {
  /** Drawn under the headline, so that it is seen before the press; null where there is nothing to say. */
  readonly notice: ReactNode;
  /** The words of the press that goes on without a way back, or null where Approve says it. */
  readonly goOn: string | null;
}

/** Follows the wallet's ways back, so the notice goes when its words are kept in another tab. */
export function useBeforeMoney(request: Ask, walletId: string, check: CompanyCheck): BeforeMoney {
  const say = useText();
  const [told, setTold] = useState<string | null>(null);
  const ways = useWaysBack(walletId);
  const back = canComeBack(ways);
  const about = aboutOf(request, check);
  const tells = about !== null && back === 'no';
  if (tells && told !== walletId) setTold(walletId);
  // Where the notice already says that nothing was read, the note does not say it again.
  const note = isDeposit(request) && !(tells && about === 'deposit-not-known') && (
    <OneKeyNote request={request} check={check} />
  );
  if (tells)
    return {
      notice: (
        <>
          <NoWayBackYet walletId={walletId} about={about} />
          {note}
        </>
      ),
      goOn: say(about === 'payee' ? 'before-money.payee-anyway' : 'before-money.deposit-anyway')
    };
  return {
    notice: (
      <>
        {back === 'yes' && told === walletId && (
          <StatusAlert tone="success" role="status" title={say('before-money.can')}>
            {ways.words === null ? undefined : say('before-money.kept-words')}
          </StatusAlert>
        )}
        {note}
      </>
    ),
    goOn: null
  };
}

function NoWayBackYet({ walletId, about }: { readonly walletId: string; readonly about: About }): ReactNode {
  const say = useText();
  return (
    <StatusAlert
      tone="warning"
      title={say(
        about === 'payee' ? 'before-money.payee' : about === 'deposit' ? 'before-money.deposit' : 'before-money.maybe'
      )}
    >
      <p className="m-0">{say(about === 'payee' ? 'way-back.none-why' : 'before-money.deposit-why')}</p>
      {about === 'deposit-checking' && <p className="m-0">{say('before-money.checking')}</p>}
      {about === 'deposit-not-known' && <p className="m-0">{say('before-money.not-checked')}</p>}
      <div className="mt-3 flex flex-wrap items-center gap-2 [&_a]:no-underline!">
        <Button asChild>
          <a href={`${ORIGIN}/${wordsHref(walletId, { waiting: true })}`} target="_blank" rel="noopener noreferrer">
            {say('before-money.words-in-a-tab')}
          </a>
        </Button>
        <span>{say('before-money.then-here')}</span>
      </div>
    </StatusAlert>
  );
}

/** Where one key is enough to take what a deposit puts in, or that this could not be read: never silence for not known. */
function OneKeyNote({ request, check }: { readonly request: ActRequest; readonly check: CompanyCheck }): ReactNode {
  const say = useText();
  if (check.of === 'checking') return null;
  const read = readOf(request, check);
  if (read === null) return <StatusAlert title={say('one-key.not-read')}>{say('one-key.not-read-why')}</StatusAlert>;
  const vault = oneKeyIn(read.asks, read.vault);
  const needed = read.seats.threshold;
  const admin = oneIsEnough(needed) || !SUPER_ADMINS_ARE_HELD_TO_THEIR_NUMBER;
  if (vault === 'no' && !admin) return null;
  const byAdmin = oneIsEnough(needed)
    ? say('one-key.super-admin')
    : say('one-key.super-admin-any', { threshold: needed });
  if (vault === 'no') return <StatusAlert title={byAdmin}>{say('one-key.super-admin-why')}</StatusAlert>;
  return (
    <StatusAlert title={say(`one-key.vault-${vault}`)}>
      <p className="m-0">{say('one-key.vault-why')}</p>
      {admin && <p className="m-0">{byAdmin}</p>}
    </StatusAlert>
  );
}

/** The company of a deposit, read here for a window that has not read it yet; any other ask reads nothing. */
export function useDepositCheck(request: ActRequest, asks: boolean, read: LabelReader): CompanyCheck {
  const deposit = asks && isDeposit(request);
  const label: CompanyLabel | null = deposit ? readCompanyLabel(request.intent.fields['company']) : null;
  const account: AccountAddress | null = deposit ? readAccountAddress(request.intent.fields['account']) : null;
  const check = useCompanyCheck(label, account, read);
  return check.of === 'carries' && check.label !== label ? { of: 'no-label' } : check;
}
