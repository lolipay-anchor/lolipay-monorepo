import { createHmac, timingSafeEqual } from 'crypto';

export const DIDIT_FRESHNESS_SECS = 300;

export type DeliveryVerdict = { trusted: boolean; reason?: string };

export function verifyDiditDelivery(delivery: {
  raw: Buffer | undefined;
  signature: string;
  timestamp: string;
  secret: string;
}): DeliveryVerdict {
  const { raw, signature, timestamp, secret } = delivery;

  if (!secret.trim()) return { trusted: false, reason: 'no webhook secret is configured' };

  if (!Buffer.isBuffer(raw) || raw.length === 0) {
    return { trusted: false, reason: 'the bytes of this delivery were not captured' };
  }

  const sent = Number(timestamp);
  if (!Number.isFinite(sent)) {
    return { trusted: false, reason: 'timestamp is outside the freshness window' };
  }
  if (Math.abs(Math.floor(Date.now() / 1000) - sent) >= DIDIT_FRESHNESS_SECS) {
    return { trusted: false, reason: 'timestamp is outside the freshness window' };
  }

  const expected = createHmac('sha256', secret).update(raw).digest('hex');
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(signature, 'utf8');
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    return { trusted: false, reason: 'signature does not match the bytes that arrived' };
  }
  return { trusted: true };
}

export function customerTag(secret: string, customerRef: string): string {
  return createHmac('sha256', secret).update(`lolipay-customer:${customerRef}`).digest('hex');
}

export function customerTagMatches(secret: string, customerRef: string, tag: string | undefined): boolean {
  if (!secret.trim() || !tag) return false;
  const a = Buffer.from(customerTag(secret, customerRef), 'utf8');
  const b = Buffer.from(tag, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}

export function customerTagKey(cfg: { diditWebhookSecret: string }): string {
  return cfg.diditWebhookSecret;
}
