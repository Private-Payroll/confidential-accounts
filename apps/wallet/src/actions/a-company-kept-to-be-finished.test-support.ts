/** A company this wallet founded and has not finished, as its saved keys keep it, and the account builder stood in for as its worker. */
import type { Identity } from 'midnight-identity/keys/derivation';
import { committeeKeyFor } from 'midnight-identity/profile/committee-key';
import type { CompanyLabel } from 'midnight-identity/profile/company-label';
import { firstPayKeyFor } from 'midnight-identity/profile/seat-keys';
import { foundTheCompanyHere } from 'vaults-core/core/company-founding.js';
import { toHex } from 'vaults-core/core/crypto.js';
import { MADE_ON_THE_DEVICE } from 'vaults-core/core/founding-request.js';
import { accountStartOf, assetBlindingOf } from 'vaults-core/midnight/commitments.js';
import { type Keyring, type SavedCreation, withCreation, withNewSeat } from 'vaults-web-shared/keyring-blob.js';

import type { BuilderWorkerLike } from '../chain/account-builder-client.js';
import { foundingSeatOf } from '../keyring/founding-seat.js';

/** A company `identity` founded for `label`, as its saved keys keep it before its account is built, but for `over`. */
export const keptFor = async (
  identity: Identity,
  label: CompanyLabel,
  over: Partial<SavedCreation> = {},
  seatOf = label
): Promise<{ keys: Keyring; creation: SavedCreation }> => {
  const seat = await foundingSeatOf(identity, seatOf);
  const founded = foundTheCompanyHere({
    name: 'Acme Ltd',
    signer: { name: 'Priya' },
    userId: 'usr_a',
    label,
    seat: { signingPublicKey: seat.signingPublicKey, wrappingPublicKey: seat.wrappingPublicKey, leaf: seat.leaf },
    signingSecret: seat.signingSecret,
    firstPayKey: toHex(firstPayKeyFor(identity, label)),
    assetBlindingOf,
    startOf: accountStartOf
  });
  const walletKey = { tag: 'schnorr' as const, value: String(committeeKeyFor(identity, label).value).toLowerCase() };
  const creation: SavedCreation = {
    accountId: founded.account.id,
    person: 'usr_a',
    label,
    foundingKey: walletKey,
    request: MADE_ON_THE_DEVICE.parse({
      name: 'Acme Ltd',
      signers: [{ name: 'Priya', role: 'admin' }],
      threshold: 1,
      companyLabel: label,
      foundingKey: walletKey,
      founding: founded
    }),
    made: true,
    recorded: false,
    deploy: null,
    signed: null,
    ...over
  };
  const keys = withCreation(
    withNewSeat({ accounts: {} }, creation.accountId, {
      signerId: founded.seat.signerId,
      signingSecret: seat.signingSecret,
      wrappingSecret: seat.wrappingSecret,
      blinding: seat.blinding,
      scope: seat.scope
    }),
    creation
  );
  return { keys, creation };
};

/** The wallet's account builder stood in for as its worker: it says it listens, then answers each ask under the ask's own id. */
export const aBuilderAnswering = (answer: (ask: Record<string, unknown>) => Promise<unknown>): BuilderWorkerLike => {
  const hears: ((event: { data: unknown }) => void)[] = [];
  const say = (data: unknown) => {
    for (const listener of hears) listener({ data });
  };
  return {
    postMessage: (message) => {
      if (typeof message !== 'object' || message === null) throw new Error('the builder was sent no ask');
      const { id, ...ask } = Object.fromEntries(Object.entries(message));
      answer(ask).then(
        (reply) =>
          say(
            typeof reply === 'object' && reply !== null
              ? { ...reply, id }
              : { id, ok: false, error: `this test builds nothing for ${String(ask['ask'])}` }
          ),
        (e: unknown) => say({ id, ok: false, error: e instanceof Error ? e.message : String(e) })
      );
    },
    addEventListener: (type: string, listener: (event: { data: unknown; message?: string }) => void) => {
      if (type !== 'message') return;
      hears.push(listener);
      queueMicrotask(() => listener({ data: { kind: 'account-builder-ready' } }));
    }
  };
};
