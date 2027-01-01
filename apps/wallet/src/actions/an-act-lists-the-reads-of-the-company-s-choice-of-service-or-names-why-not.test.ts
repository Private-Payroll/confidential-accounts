/** An act that does not list every read of the company's choice of service gets our service without reading the choice
 * (`companyServiceHere`), so each act that misses a read is named here with its reason. */
import { ACT_INTENTS, listsRoute, SERVICE_CHOICE_READS } from 'midnight-identity/profile/act-intents';
import { intentShapeOf } from 'midnight-identity/profile/act-shape';
import { describe, expect, it } from 'vitest';

const missesOf = (name: string): readonly string[] => {
  const shape = intentShapeOf(name);
  if (shape === undefined) return ['no shape'];
  return SERVICE_CHOICE_READS.filter((route) => !listsRoute(shape, route)).map(
    (route) => `${route.method} ${route.path}`
  );
};

/** Acts that miss at least one read, each with why a call through our service is right for it. */
const NOT_READING: Readonly<Record<string, string>> = {
  'finish-company': 'it makes the company, so no choice of service has been filed to read',
  'claim-by-address': 'it runs before this device holds a seat, so there is no seat to open the record with',
  'join-by-code': 'it runs before this device holds a seat, so there is no seat to open the record with',
  'seat-invited':
    'its hand-over is built with the default of handOverFor, our service, and reads no choice (the gap this test keeps in view, left as it is)',
  'change-super-admins':
    'a super admin need hold no seat of the company, so there is no company key to open the record of the choice with',
  recovery: 'it runs without the service on purpose and asks the page for no call to it',
  'drop-role-change': 'it only withdraws a role change that was not filed and sends nothing through any service',
  'reader-keys':
    'it signs and sends nothing, so no hand-over is built that the choice could redirect; it lists no manifest entries read',
  wrap: "it turns a token in the person's own account, and asks no service for anything",
  unwrap: "it turns a token in the person's own account, and asks no service for anything"
};

describe("an act that does not list the reads of the company's choice of service is named with its reason", () => {
  it('every act lists the reads or is named below', () => {
    const missing = Object.keys(ACT_INTENTS).filter(
      (name) => missesOf(name).length > 0 && NOT_READING[name] === undefined
    );
    expect(missing.map((n) => `${n}: ${missesOf(n).length} of ${SERVICE_CHOICE_READS.length} reads missing`)).toEqual(
      []
    );
  });

  it('an act named below still misses a read, with a reason of some length', () => {
    for (const [name, why] of Object.entries(NOT_READING)) {
      expect(missesOf(name).length, `${name} now lists every read: drop its line`).toBeGreaterThan(0);
      expect(why.length, `${name} has no reason`).toBeGreaterThan(20);
    }
    expect(Object.keys(NOT_READING).filter((n) => !(n in ACT_INTENTS))).toEqual([]);
  });

  it("an act that files the company's choice lists every read", () => {
    expect(missesOf('choose-company-service')).toEqual([]);
  });
});
