/** A one-off payment raised at the person's earlier seat: their next one is told which proposal it is, and raises no other. */
import { testBrowser } from 'midnight-identity/store/browser-store.test-support';
import { canonical, type Hex, seal } from 'vaults-core/core/crypto.js';
import { TRANSFER } from 'vaults-core/core/proposal-filing.js';
import { sealRecord } from 'vaults-core/core/sealed-records.js';
import type { SealedProposal } from 'vaults-core/core/types.js';
import type { OneOffOpened } from 'vaults-core/midnight/one-off-record.js';
import { afterEach, expect, it, vi } from 'vitest';

import type * as OneOffHere from './one-off-here.js';
import type * as RunRebuiltHere from './run-rebuilt-here.js';
import { recordsHere } from './testing/records-here.js';
import { standIn } from './vault-operation.test-support.js';

const ACCOUNT_ID = 'acc_acme';
const KEY = '5e'.repeat(32) as Hex;
const [VAULT, ASSET, CHAIN_ID] = ['ab'.repeat(32), '9d'.repeat(32), 'c1'.repeat(32)] as readonly Hex[];
const [EARLIER_SEAT, SEAT_NOW] = ['11'.repeat(32), '22'.repeat(32)] as const;
const RAISED_AT = Date.UTC(2030, 0, 1);
const CLOSES_AT = BigInt(RAISED_AT / 1000 + 7 * 86_400);
const asked = standIn<OneOffOpened>({
  vault: VAULT,
  asset: ASSET,
  amount: 40n,
  payee: { address: 'addr', network: 'undeployed' },
  reason: 'May',
  run: { closesAt: CLOSES_AT }
});

const world = vi.hoisted(() => ({ filedByKey: '', recordOpens: true, listed: true }));
const proposal = (): SealedProposal =>
  standIn<SealedProposal>({
    id: 'prop_7',
    accountId: ACCOUNT_ID,
    chainId: CHAIN_ID,
    keyEpoch: 0,
    createdAt: new Date(RAISED_AT).toISOString(),
    filedBy: { publicKey: world.filedByKey, signature: '00' },
    sealed: sealRecord(
      'proposals',
      ACCOUNT_ID,
      {
        kind: TRANSFER,
        vault: VAULT,
        sealedPayload: seal(canonical({ __change: { asset: ASSET, amount: 40n } }), KEY)
      },
      KEY
    )
  });
vi.mock('./run-rebuilt-here.js', async (real) => ({
  ...(await real<typeof RunRebuiltHere>()),
  proposalsListedHere: async () => Object.assign([], { setAside: world.listed ? [proposal()] : [] })
}));
vi.mock('./one-off-here.js', async (real) => ({
  ...(await real<typeof OneOffHere>()),
  oneOffRaisedByHere: async () => {
    if (!world.recordOpens) throw new Error('its record is not signed by a signer of the company');
    return { id: 'one_1', oneOff: asked };
  }
}));
const { oneOffsRaised, oneOffUnderWay, OneOffRaisedAtAnotherSeat, slotOfAPayment } =
  await import('./one-off-under-way.js');
const { signingPublicKeyOf } = await import('vaults-core/core/crypto.js');

afterEach(() => {
  Object.assign(world, { recordOpens: true, listed: true });
});

/** What a press at the new seat finds of the payment this browser raised at the earlier one, `days` after it was raised. */
const pressed = async (days = 1) => {
  world.filedByKey = signingPublicKeyOf(EARLIER_SEAT as Hex);
  const raised = oneOffsRaised(recordsHere(testBrowser()), { wrappingSecret: '4d'.repeat(32) as Hex });
  await raised.claim(slotOfAPayment(asked), {
    id: 'prop_7',
    chainId: CHAIN_ID!,
    createdAt: new Date(RAISED_AT).toISOString(),
    closesAt: String(CLOSES_AT)
  });
  return oneOffUnderWay(
    standIn<Parameters<typeof oneOffUnderWay>[0]>({
      accountId: ACCOUNT_ID,
      records: {
        proposals: async () => [],
        roundsOnChain: async () => ({ [CHAIN_ID!]: { held: 'open', approvals: 0 } })
      },
      material: { signingSecret: SEAT_NOW },
      chainTime: async () => RAISED_AT + days * 86_400_000,
      raised
    }),
    KEY,
    asked
  );
};

it('names the proposal to open while it stands, and never carries it on or raises a second', async () => {
  /* RED WHEN: only this seat's own proposals are looked through, so the person is told to try again in a minute, for days. */
  const stopped = await pressed().catch((e: unknown) => e);
  expect(stopped).toBeInstanceOf(OneOffRaisedAtAnotherSeat);
  expect(stopped).toMatchObject({ proposal: 'prop_7' });
});

it('believes it no more easily than any other: one whose record is not believed, or that is not listed, is not named', async () => {
  world.recordOpens = false;
  await expect(pressed()).rejects.toThrow(/prop_7 still stands and could not be read here/u);
  world.listed = false;
  await expect(pressed()).rejects.toThrow(/cannot tell whether you already raised this payment/u);
});

it('is over once its window has ended, and the same payment may be raised again', async () => {
  expect(await pressed(8)).toMatchObject({ under: null, over: expect.any(String) });
});
