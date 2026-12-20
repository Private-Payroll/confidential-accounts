/** The service's answers to a sign-in, read before this tab takes anything from them. */
import { z } from 'zod';

import { ServiceAnswerUnread } from './service-answer-unread.js';

/** The person a service answer names; its other fields are kept as sent. */
const PERSON = z.looseObject({ id: z.string(), name: z.string(), email: z.string().nullable().optional() });
const CHALLENGE = z.object({ nonce: z.string(), expiresAt: z.string(), handle: z.string() });
const SIGNED_IN = z.object({ user: PERSON, address: z.string().nullable().optional() });
const SIGNED_IN_NOW = z.object({ user: PERSON });

/** A sign-in another screen hands over: a person and the address the sign-in was for. */
export const HANDED_OVER = z.object({ user: PERSON, address: z.string().min(1) });

const NO_PERSON = "the service's answer names no person signed in, so this tab did not take it.";

const readOrRefuse = <T>(schema: z.ZodType<T>, answer: unknown, says: string): T => {
  const read = schema.safeParse(answer);
  if (!read.success) throw new ServiceAnswerUnread(says, { cause: read.error });
  return read.data;
};

/** The service's sign-in challenge. @throws {ServiceAnswerUnread} when the answer is not one: the wallet is then not asked. */
export const challengeOf = (answer: unknown) =>
  readOrRefuse(CHALLENGE, answer, "the service's sign-in challenge is not one, so your wallet was not asked.");

/** The person and address a sign-in answer names. @throws {ServiceAnswerUnread} when it names no person. */
export const signedInOf = (answer: unknown) => readOrRefuse(SIGNED_IN, answer, NO_PERSON);

/** The person the service says is signed in now. @throws {ServiceAnswerUnread} when it names no person. */
export const signedInNowOf = (answer: unknown) => readOrRefuse(SIGNED_IN_NOW, answer, NO_PERSON);
