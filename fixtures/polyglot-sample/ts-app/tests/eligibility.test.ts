import { describe, expect, it } from 'vitest';
import { isEligible } from '../src/eligibility.js';

describe('isEligible', () => {
  it('returns true for age 25 (intentionally omits boundary age 18)', () => {
    expect(isEligible(25)).toBe(true);
  });
});
