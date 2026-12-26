import type { HttpRequest, HttpResponse } from './types.js';

export const adminRoutePath = '/api/admin/orders/purge';

/**
 * Seeded blind spot (c):
 * Zero-coverage exported route handler. No test imports or invokes it.
 */
export async function handlePurgeExpiredOrdersRoute(
  req: HttpRequest,
  res: HttpResponse,
): Promise<void> {
  const adminToken = req.headers['x-admin-token'];
  if (!adminToken) {
    res.status(401).json({ error: 'Missing admin token' });
    return;
  }

  const rawDays = req.params.days ?? '30';
  const retentionDays = Number.parseInt(rawDays, 10);
  if (!Number.isFinite(retentionDays) || retentionDays < 1) {
    res.status(400).json({ error: 'Invalid retentionDays parameter' });
    return;
  }

  res.status(200).json({ purged: true, retentionDays });
}
