import { describe, expect, it } from 'vitest';

const aCall = async (): Promise<number> => 7;

describe('a promise handed to a synchronous matcher is refused in every test', () => {
  it('throws when a synchronous matcher is given a promise, negated or not', () => {
    expect(() => expect(aCall()).toBeDefined()).toThrow(/toBeDefined was given a promise/);
    expect(() => expect(aCall()).not.toBeNull()).toThrow(/resolves\.toBeNull/);
    expect(() => expect(aCall()).toEqual(7)).toThrow(/given a promise/);
  });

  it('lets .resolves and .rejects check what the promise settles to', async () => {
    await expect(aCall()).resolves.toBe(7);
    await expect(Promise.reject(new Error('no'))).rejects.toThrow('no');
  });

  it('lets a matcher about the promise itself see the promise', () => {
    expect(aCall()).toBeInstanceOf(Promise);
  });
});
