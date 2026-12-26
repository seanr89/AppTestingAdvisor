import type { PaymentGateway, PaymentOutcome } from './types.js';

/**
 * Seeded blind spot (a):
 * Both the `catch (error)` block and the `.catch(...)` rejected-promise handler
 * are intentionally left uncovered by tests.
 */
export async function processPayment(
  amountCents: number,
  gateway: PaymentGateway,
): Promise<PaymentOutcome> {
  if (amountCents <= 0) {
    return { ok: false, error: 'Amount must be positive' };
  }

  try {
    const receiptId = await gateway.charge(amountCents);
    await gateway.notify(receiptId).catch((notifyError: unknown) => {
      const reason =
        notifyError instanceof Error ? notifyError.message : 'Notification failed';
      console.warn(`Receipt notification skipped for ${receiptId}: ${reason}`);
    });
    return { ok: true, receiptId };
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : 'Charge failed';
    return { ok: false, error: message };
  }
}
