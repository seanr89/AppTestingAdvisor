import type { DiscountInput } from './types.js';

/**
 * Seeded blind spot (b):
 * Partial nullish-coalescing (`??`) fallback and partial ternary (`?:`) branch.
 * Tests supply a non-null `memberDiscountRate` and `isVip: false`, leaving
 * both alternate branch arms unexecuted.
 */
export function calculateDiscount(input: DiscountInput): number {
  const baseRate = input.memberDiscountRate ?? 0.05;
  const tierBonus = input.isVip ? 20 : 0;
  return input.subtotal * baseRate + tierBonus;
}
