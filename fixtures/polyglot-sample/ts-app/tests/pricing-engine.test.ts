import { describe, expect, it } from 'vitest';
import { computeOrderTotal } from '../src/pricing-engine.js';

describe('computeOrderTotal', () => {
  it('computes US order with mixed categories, taxability, and free standard shipping', () => {
    const total = computeOrderTotal(
      [
        { unitPrice: 100, quantity: 1, taxable: true, category: 'standard' },
        { unitPrice: 20, quantity: 1, taxable: false, category: 'food' },
      ],
      'US',
      false,
    );
    // standard: 100 (taxable), food: 19 (not taxable), US tax: 8, shipping: 0
    expect(total).toBe(127);
  });

  it('computes EU order with luxury markup and express shipping', () => {
    const total = computeOrderTotal(
      [{ unitPrice: 50, quantity: 1, taxable: true, category: 'luxury' }],
      'EU',
      true,
    );
    // luxury: 55 (taxable), EU tax: 11, express shipping: 25
    expect(total).toBe(91);
  });

  it('computes OTHER region order below free-shipping threshold', () => {
    const total = computeOrderTotal(
      [{ unitPrice: 30, quantity: 1, taxable: false, category: 'standard' }],
      'OTHER',
      false,
    );
    // standard: 30, tax: 0, shipping: 10
    expect(total).toBe(40);
  });
});
