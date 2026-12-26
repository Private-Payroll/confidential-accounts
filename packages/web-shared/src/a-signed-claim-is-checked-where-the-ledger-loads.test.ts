/** A wallet's signed claim of an unshielded address is checked where the ledger loads: the page asks its vault
 * builder's worker and the wallet calls the check itself, and both answer as the ledger's signature check does. */
import { signatureVerifyingKey } from '@midnightntwrk/ledger-v9';
import { Buffer } from 'buffer';
import { identityFromSecret } from 'midnight-identity';
import type { AddressClaimFor, UnshieldedAddressClaim } from 'midnight-identity/profile/address-claim';
import { signUnshieldedClaim, unshieldedClaimRefusal } from 'midnight-identity/profile/address-claim-signed';
import { companyLabelOf } from 'midnight-identity/profile/company-label';
import { addressOfVerifyingKey } from 'midnight-identity/profile/disclosure';
import { signJoinCode } from 'midnight-identity/profile/join-code';
import { type Hex, newSigningKeypair, signingPublicKeyOf } from 'vaults-core/core/crypto.js';
import { sealPerson } from 'vaults-core/core/person-record.js';
import { signCompanyFiling, toCompanyWire } from 'vaults-core/midnight/sealed-record-wire.js';
import { unshieldedPayeeFor } from 'vaults-core/testing/payees.js';
import { describe, expect, it, vi } from 'vitest';

import { type ClaimRefusal, readPeopleHere } from './people-read-here.js';
import { serviceSource } from './records-source.js';
import { serviceCallOf } from './service-asks.js';
import { signedClaimRefusal } from './signed-claim-refusal.js';
import type * as PageDoors from './vault-page-doors.js';
import type { VaultAsk } from './vault-worker-client.js';
import { answerVaultAsk } from './vault-worker-entry.js';

/* The company's records believe every filing here, so a read turns only on the claim's check. */
vi.mock('./vault-page-doors.js', async (real) => ({
  ...(await real<typeof PageDoors>()),
  judgeIn: () => () => null,
  namedHere: () => []
}));

const NETWORK = 'undeployed';
const walletOf = (n: number) => identityFromSecret(new Uint8Array(32).fill(n));
const unshieldedOf = (n: number): string =>
  addressOfVerifyingKey(
    signatureVerifyingKey({ tag: 'schnorr', value: Buffer.from(walletOf(n).moneyAt(0).night).toString('hex') }).value,
    NETWORK
  );
const FOR: AddressClaimFor = Object.freeze({
  company: 'acme-label',
  person: 'emp_0123456789abcdef0123',
  payslipKey: 'ab'.repeat(32),
  address: unshieldedOf(5),
  network: NETWORK
});
const GOOD = signUnshieldedClaim(walletOf(5), 0, FOR);
const FORGED = { ...signUnshieldedClaim(walletOf(6), 0, { ...FOR, address: unshieldedOf(6) }), address: FOR.address };
const FLIPPED = { ...GOOD, signature: (GOOD.signature[0] === '0' ? '1' : '0') + GOOD.signature.slice(1) };

const inTheWorker = async (claim: UnshieldedAddressClaim, f: AddressClaimFor) => {
  const ask: VaultAsk = { id: 7, network: NETWORK, ask: 'address-claim-refusal', claim, for: f };
  const answer = await answerVaultAsk(vi.fn().mockResolvedValue({}), ask);
  if (!answer.ok || answer.ask !== 'address-claim-refusal')
    throw new Error(`the worker did not answer the check: ${JSON.stringify(answer)}`);
  return answer.refusal;
};

describe('a signed claim of an unshielded address', () => {
  /* RED WHEN: the page's vault builder cannot check a claim, or believes one the ledger's signature check refuses. */
  it('is answered by the vault builder exactly as the signature check answers it', async () => {
    expect(await inTheWorker(GOOD, FOR)).toBeNull();
    for (const claim of [FORGED, FLIPPED]) {
      const refused = await inTheWorker(claim, FOR);
      expect(refused).not.toBeNull();
      expect(refused).toBe(unshieldedClaimRefusal(claim, FOR, NETWORK));
    }
    expect(await inTheWorker(GOOD, { ...FOR, payslipKey: 'cd'.repeat(32) })).not.toBeNull();
  });

  /* RED WHEN: the check the wallet fills a read with believes a claim the signature check refuses, or refuses a good one. */
  it('is answered in the wallet exactly as the signature check answers it', async () => {
    expect(await signedClaimRefusal(GOOD, FOR)).toBeNull();
    for (const claim of [FORGED, FLIPPED]) {
      expect(await signedClaimRefusal(claim, FOR)).toBe(unshieldedClaimRefusal(claim, FOR, NETWORK));
      expect(await signedClaimRefusal(claim, FOR)).not.toBeNull();
    }
    expect(await signedClaimRefusal(GOOD, { ...FOR, network: 'preview' })).not.toBeNull();
  });
});

const VK = '11'.repeat(32) as Hex;
const KEYS = { epoch: 0, newest: 0, key: VK, keyAt: () => VK, sealing: () => ({ key: VK, epoch: 0 }) };
const LABEL = companyLabelOf(new Uint8Array(32).fill(0xc1));
const SEAT = newSigningKeypair().secret;
const TYPED = 'mn_addr_stagenet1qgpqyqszqgpqyqszqgpqyqszqgpqyqszqgpqyqszqgpqyqszqgpq8fl0tq';
const PAYSLIP = '02'.repeat(32);
const code = signJoinCode(walletOf(2), LABEL, 'usr_2', { kind: 'payee', address: TYPED, payslipKey: PAYSLIP });
const bo = {
  id: 'emp_0123456789abcdef0123',
  accountId: 'c1',
  name: 'Bo',
  email: null,
  title: 'Designer',
  asset: 'NIGHT',
  baseAmount: 1n,
  startDate: '2026-02-01',
  status: 'active' as const,
  invitedAddress: TYPED,
  address: unshieldedPayeeFor('02'.repeat(32), 'stagenet'),
  wrappingPublicKey: PAYSLIP,
  handedOverBy: code.committeeKey.value,
  payeeCode: code,
  addressClaim: {
    kind: 'unshielded' as const,
    address: TYPED,
    verifyingKey: 'aa'.repeat(32),
    signature: 'ff'.repeat(64)
  },
  admittedBy: null,
  admittedAt: null,
  madeBy: signingPublicKeyOf(SEAT),
  madeAt: '2026-09-01T00:00:00Z',
  selfRaised: false
};
const filed = toCompanyWire(signCompanyFiling(sealPerson(bo, 1, 1, VK), SEAT));
const readerWith = (claimRefusal: ClaimRefusal) => ({
  company: { id: 'c1', label: LABEL, viewingKey: KEYS },
  network: 'stagenet' as const,
  claimRefusal,
  directory: vi.fn().mockResolvedValue({}),
  view: serviceSource(
    serviceCallOf(async (path: string) =>
      path.endsWith('/people')
        ? { status: 200, body: { people: [{ filed, handedOver: false }] } }
        : { status: 404, body: {} }
    ),
    'c1'
  )
});

describe('a read of the people, with the claim check as its door', () => {
  it('pays a person added by an unshielded address only when the door answers null', async () => {
    const read = await readPeopleHere(readerWith(async () => null));
    expect(read.people.map((p) => p.person.id)).toEqual([bo.id]);
  });

  /* RED WHEN: a claim check that fails is read as the person being payable. */
  it('refuses the read when the door throws, and never reads the person as payable', async () => {
    await expect(
      readPeopleHere(
        readerWith(async () => {
          throw new Error('the vault builder stopped');
        })
      )
    ).rejects.toThrow(/stopped/u);
  });

  /* RED WHEN: a door that answers anything but null, undefined among it, lets the person be paid. */
  it.each([undefined, '', 0, false])('reads an answer of %s from the door as a refusal', async (answer) => {
    const read = await readPeopleHere(readerWith(vi.fn().mockResolvedValue(answer)));
    expect(read.people).toEqual([]);
    expect(read.notPayable.map((n) => [n.here.person.id, /claim/u.test(n.why)])).toEqual([[bo.id, true]]);
  });
});
