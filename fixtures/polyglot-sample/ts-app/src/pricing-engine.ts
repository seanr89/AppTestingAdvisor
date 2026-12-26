import type { PricingLineItem, TaxRegion } from './types.js';

/**
 * Seeded control case (e):
 * 100%-covered complex function. With zero uncovered lines/branches,
 * its SymbolRisk must evaluate to 0 so it never pollutes the triage queue.
 */
export function computeOrderTotal(
  items: PricingLineItem[],
  region: TaxRegion,
  expressShipping: boolean,
): number {
  let subtotal = 0;
  let taxableTotal = 0;

  for (const item of items) {
    const lineAmount = item.unitPrice * item.quantity;
    let adjusted = lineAmount;

    switch (item.category) {
      case 'food':
        adjusted = lineAmount * 0.95;
        break;
      case 'luxury':
        adjusted = lineAmount * 1.1;
        break;
      default:
        adjusted = lineAmount;
        break;
    }

    subtotal += adjusted;
    if (item.taxable) {
      taxableTotal += adjusted;
    }
  }

  let taxRate = 0;
  if (region === 'US') {
    taxRate = 0.08;
  } else if (region === 'EU') {
    taxRate = 0.2;
  }

  const shipping = expressShipping ? 25 : subtotal >= 100 ? 0 : 10;
  return Number((subtotal + taxableTotal * taxRate + shipping).toFixed(2));
}
