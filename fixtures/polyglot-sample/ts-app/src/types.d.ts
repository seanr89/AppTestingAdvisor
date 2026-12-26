export interface HttpRequest {
  params: Record<string, string | undefined>;
  headers: Record<string, string | undefined>;
  body?: unknown;
}

export interface HttpResponse {
  status(code: number): HttpResponse;
  json(payload: unknown): void;
}

export interface PaymentGateway {
  charge(amountCents: number): Promise<string>;
  notify(receiptId: string): Promise<void>;
}

export interface PaymentOutcome {
  ok: boolean;
  receiptId?: string;
  error?: string;
}

export interface DiscountInput {
  subtotal: number;
  memberDiscountRate?: number | null;
  isVip?: boolean;
}

export type ItemCategory = 'standard' | 'food' | 'luxury';
export type TaxRegion = 'US' | 'EU' | 'OTHER';

export interface PricingLineItem {
  unitPrice: number;
  quantity: number;
  taxable: boolean;
  category: ItemCategory;
}
