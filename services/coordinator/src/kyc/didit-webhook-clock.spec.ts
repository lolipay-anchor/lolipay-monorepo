import { createHmac } from 'crypto';
import { DiditRefusalsService } from '../monitoring/didit-refusals.service';
import { DiditWebhookController } from './didit-webhook.controller';

const SECRET = 'example-webhook-secret-not-a-real-one';

describe('a signed delivery whose own clock this anchor will not order by is counted and applied to nothing', () => {
  it.each([
    ['milliseconds', () => Date.now()],
    ['the far future', () => Math.floor(Date.now() / 1000) + 86400],
    ['the far past', () => Math.floor(Date.now() / 1000) - 86400],
    ['something that is not a number', () => 'tomorrow'],
    ['nothing at all', () => undefined],
  ])('drops a delivery carrying %s', async (_n, bodyTime) => {
    const raw = JSON.stringify({ timestamp: bodyTime(), session_id: 'sess-1', status: 'Approved', vendor_data: 'G', environment: 'sandbox' });
    const refusals = new DiditRefusalsService();
    const sep12: any = { applyDelivery: jest.fn() };
    const c = new DiditWebhookController({ diditWebhookSecret: SECRET, kycRequireAml: true } as any, sep12, refusals);
    const now = String(Math.floor(Date.now() / 1000));
    await c.receive({
      rawBody: Buffer.from(raw),
      headers: { 'x-signature': createHmac('sha256', SECRET).update(Buffer.from(raw)).digest('hex'), 'x-timestamp': now },
    });
    expect(sep12.applyDelivery).not.toHaveBeenCalled();
    expect(refusals.state().count).toBe(1);
    expect(refusals.state().lastReason).toMatch(/time/);
  });

  it('applies the same delivery when its clock is fresh', async () => {
    const raw = JSON.stringify({ timestamp: Math.floor(Date.now() / 1000), session_id: 'sess-1', status: 'Approved', vendor_data: 'G', environment: 'sandbox' });
    const sep12: any = { applyDelivery: jest.fn() };
    const c = new DiditWebhookController({ diditWebhookSecret: SECRET, kycRequireAml: true } as any, sep12, new DiditRefusalsService());
    await c.receive({
      rawBody: Buffer.from(raw),
      headers: {
        'x-signature': createHmac('sha256', SECRET).update(Buffer.from(raw)).digest('hex'),
        'x-timestamp': String(Math.floor(Date.now() / 1000)),
      },
    });
    expect(sep12.applyDelivery).toHaveBeenCalledTimes(1);
  });
});
