/** The company's people as a test reads them written whole: each person checked as a device would take them, or refused. */
import { readAddressClaim } from 'midnight-identity/profile/address-claim';
import { isCompanyLabel } from 'midnight-identity/profile/company-label';
import { JOIN_CODE_SCHEMA, joinCodeSignedBy, readJoinParts } from 'midnight-identity/profile/join-code';
import { z } from 'zod';

import { isAssetId } from '../core/assets.js';
import { orNull } from '../core/company-records-served.js';
import { EMPLOYEE_CLASSIFICATIONS } from '../core/invitation.js';
import type { RosterEmployee } from '../core/types.js';
import { messageOf } from '../core/what-was-thrown.js';
import { isNetworkName } from '../midnight/network.js';
import { payeeOf } from '../midnight/payee-address.js';
import { PERSON_STANDINGS } from '../midnight/sealed-record-wire.js';

const readWith = <T>(what: string, read: (value: unknown) => T | null): z.ZodType<T> =>
  z.unknown().transform((value, ctx): T => {
    const got = read(value);
    if (got === null) ctx.addIssue({ code: 'custom', message: `${what} does not read as one` });
    return got ?? z.NEVER;
  });

const walletKey = z.object({ tag: z.string(), value: z.string() });
const joinCode = z
  .object({
    schema: z.literal(JOIN_CODE_SCHEMA),
    company: z.string().refine(isCompanyLabel),
    person: z.string(),
    parts: readWith("a join code's parts", readJoinParts),
    committeeKey: walletKey,
    signature: z.string(),
    opening: z
      .object({ publicKey: z.string(), scope: z.string(), blinding: z.string(), walletKey, salt: z.string() })
      .optional(),
    seatAddress: z
      .object({ coinPublicKey: z.string(), address: z.string(), salt: z.string(), signature: z.string() })
      .optional()
  })
  .refine(joinCodeSignedBy, 'the join code is not signed by the wallet it names, over what it carries');

const payee = z
  .object({ kind: z.enum(['shielded', 'unshielded']), bech32: z.string(), network: z.string().refine(isNetworkName) })
  .transform((served, ctx) => {
    try {
      const read = payeeOf(served.bech32, served.network);
      if (read.kind === served.kind) return read;
      ctx.addIssue({ code: 'custom', message: `the address is ${read.kind}, not ${served.kind} as served` });
    } catch (e) {
      ctx.addIssue({ code: 'custom', message: messageOf(e) });
    }
    return z.NEVER;
  });

const madeBy = { madeBy: orNull(z.string()), madeAt: orNull(z.string()) };
const person: z.ZodType<RosterEmployee> = z.looseObject({
  id: z.string(),
  accountId: z.string(),
  name: z.string(),
  email: orNull(z.string()),
  title: z.string(),
  asset: z.string().refine(isAssetId),
  baseAmount: z.bigint(),
  startDate: z.string(),
  endDate: z.string().nullable().optional(),
  leavingDate: z.string().nullable().optional(),
  pay: z.array(z.object({ amount: z.bigint(), from: z.string(), ...madeBy })).optional(),
  classifications: z
    .array(z.object({ classification: z.enum(EMPLOYEE_CLASSIFICATIONS), from: z.string(), ...madeBy }))
    .optional(),
  madeBy: z.string().optional(),
  madeAt: z.string().optional(),
  status: z.enum(PERSON_STANDINGS),
  wrappingPublicKey: orNull(z.string()),
  payslipKeyFrom: z.string().nullable().optional(),
  handedOverBy: orNull(z.string()),
  admittedBy: orNull(z.string()),
  admittedAt: orNull(z.string()),
  payeeCode: joinCode.nullable().optional(),
  selfRaised: z.boolean(),
  address: orNull(payee),
  invitedAddress: z.string().nullable().optional(),
  addressClaim: readWith('an address claim', readAddressClaim).nullable().optional()
});

/** The company's people as written whole, amounts as bigints. @throws when the answer is not a list of them. */
export const servedPeopleOf = (body: unknown): RosterEmployee[] => z.array(person).parse(body);
