import { describe, expect, it, vi } from 'vitest';
import { processPayment } from '../src/payment-client.js';

describe('processPayment', () => {
  it('rejects non-positive amounts', async () => {
    const gateway = {
      charge: vi.fn(),
      notify: vi.fn(),
    };

    const result = await processPayment(0, gateway);
    expect(result).toEqual({ ok: false, error: 'Amount must be positive' });
    expect(gateway.charge).not.toHaveBeenCalled();
  });

  it('charges and notifies on happy path', async () => {
    const gateway = {
      charge: vi.fn().mockResolvedValue('rcpt-100'),
      notify: vi.fn().mockResolvedValue(undefined),
    };

    const result = await processPayment(2500, gateway);
    expect(result).toEqual({ ok: true, receiptId: 'rcpt-100' });
    expect(gateway.charge).toHaveBeenCalledWith(2500);
    expect(gateway.notify).toHaveBeenCalledWith('rcpt-100');
  });
});
