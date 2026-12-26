import { describe, expect, it } from 'vitest';
import { calculateDiscount } from '../src/discount-policy.js';

describe('calculateDiscount', () => {
  it('applies provided member discount rate for non-VIP customer', () => {
    const discount = calculateDiscount({
      subtotal: 100,
      memberDiscountRate: 0.1,
      isVip: false,
    });
    expect(discount).toBe(10);
  });
});
