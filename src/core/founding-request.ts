/** What a founding signer's device sends to make a company: one shape, kept by the device and checked by the service. */
import { z } from 'zod';

import { isAccountId, isSignerId } from './account.js';
import { HEX64 } from './crypto.js';
import { isSignerRole, type SignerRole } from './roles.js';
import { ROSTER_ID } from './roster-record.js';

export const HEX_64 = z.string().regex(HEX64);

/** Sealed under a key this service does not hold: a nonce, an empty tag (it rides inside the body), and the body. */
const SEALED = {
  iv: z.string().regex(/^[0-9a-f]{24}$/u),
  tag: z.literal(''),
  body: z.string().regex(/^(?:[0-9a-f]{2})+$/u)
};

const SIGNATURE = { publicKey: HEX_64, signature: z.string().regex(/^[0-9a-f]{128}$/u) };

/** The request's shape with `strict` refusing, at every depth, a field it does not name; without it such a field is dropped. */
const requestShape = (strict: boolean) => {
  const object = <S extends z.ZodRawShape>(shape: S) => (strict ? z.strictObject(shape) : z.object(shape));
  const sealed = object(SEALED);
  /* The first roster and the first state, signed by the founding seat; checked by their own refusals once read. */
  const firstRecord = <K extends string, I extends string>(kind: K, id: I) =>
    object({
      company: z.string(),
      kind: z.literal(kind),
      id: z.literal(id),
      version: z.literal(1),
      keyEpoch: z.literal(0),
      sealed,
      wrapped: z.tuple([]),
      filedBy: object(SIGNATURE)
    });
  const founded = object({
    seat: object({
      signerId: z.string().refine(isSignerId),
      signingPublicKey: HEX_64,
      wrappingPublicKey: HEX_64,
      leaf: HEX_64
    }),
    account: object({
      id: z.string().refine(isAccountId),
      createdAt: z.iso.datetime(),
      keyEpoch: z.literal(0),
      signerCount: z.literal(1),
      memberUserIds: z.array(z.string()).length(1),
      pendingSigners: z.tuple([]),
      wrappedKeys: z.array(object({ ...SEALED, signerId: z.string(), ephemeral: HEX_64 })).length(1),
      inboxPublicKey: HEX_64,
      sealedPolicy: sealed,
      contractAddress: z.null(),
      addressSource: z.null(),
      companyLabel: z.string(),
      wiring: z.null()
    }),
    roster: firstRecord('roster', ROSTER_ID),
    state: firstRecord('state', '0'),
    start: object({ payKeyCommitment: HEX_64 })
  });
  return object({
    name: z.string().min(1),
    signers: z.array(object({ name: z.string().min(1), role: z.custom<SignerRole>(isSignerRole) })),
    threshold: z.number().int(),
    companyLabel: z.string(),
    foundingKey: object({ tag: z.literal('schnorr'), value: HEX_64 }),
    founding: founded
  });
};

/** The request as the service reads it: a field the shape does not name, at any depth, refuses it. */
export const MADE_ON_THE_DEVICE = requestShape(true);

/** The request as the device keeps it: the same rules, a field the shape does not name left out. */
export const FOUNDING_REQUEST_KEPT = requestShape(false);

/** A request to make a company, as read by either. */
export type CompanyMadeOnTheDevice = z.infer<typeof MADE_ON_THE_DEVICE>;
