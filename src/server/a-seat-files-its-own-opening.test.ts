/**
 * A seat's opening is never a record of its own on the service: it travels sealed inside the seat's directory entry only.
 */
import type { Hex } from 'vaults-core/core/crypto.js';
import { signedWithItsEntry } from 'vaults-core/midnight/record-manifest.js';
import { toCompanyWire } from 'vaults-core/midnight/sealed-record-wire.js';
import { bodyField } from 'vaults-core/testing/answer-body.js';
import { describe, expect, it } from 'vitest';

import { aCompanyOfTwoSeats, ADA, CO, sendAs } from './a-company-of-two-seats.test-support.js';

aCompanyOfTwoSeats();

describe("A SEAT'S OPENING, ON THE SERVICE", () => {
  it('is refused as a record of its own, filed or read', async () => {
    const rec = signedWithItsEntry(
      {
        company: CO,
        // @ts-expect-error an opening is not a kind of company record: the invalid input
        kind: 'opening',
        id: ADA.seat,
        version: 1,
        keyEpoch: 0,
        sealed: { iv: '00'.repeat(12), tag: '', body: 'ab' },
        wrapped: []
      },
      ADA.signingSecret as Hex
    );
    /* RED WHEN: the service keeps a seat's opening as a record beside its entry - a second copy of the same fact. */
    const filed = await sendAs('ada')(`/api/accounts/${CO}/records/opening/${ADA.seat}/1`, {
      method: 'PUT',
      body: JSON.stringify(toCompanyWire(rec))
    });
    expect([filed.status, bodyField(filed.body, 'error')]).toEqual([
      400,
      expect.stringMatching(/is not a record a company keeps/)
    ]);
    /* RED WHEN: the service serves one. */
    const read = await sendAs('ada')(`/api/accounts/${CO}/records/opening/${ADA.seat}`, { method: 'GET' });
    expect(read.status).toBe(400);
  });
});
