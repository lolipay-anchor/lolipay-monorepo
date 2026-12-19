import { Controller, Get, INestApplication } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { ThrottlerModule } from '@nestjs/throttler';
import { HeartbeatThrottlerGuard } from '../lp/heartbeat-throttler.guard';
import { createHmac } from 'crypto';
import request from 'supertest';
import { RATE_LIMIT_POLICY } from '../app.module';
import { AppConfigService } from '../config/app-config.service';
import { PrismaService } from '../prisma/prisma.service';
import { DiditRefusalsService } from '../monitoring/didit-refusals.service';
import { DiditWebhookController } from './didit-webhook.controller';
import { Sep12Service } from './sep12.service';

const SECRET = 'example-webhook-secret-not-a-real-one';

@Controller('probe')
class ProbeController {
  @Get()
  get() {
    return 'ok';
  }
}

describe('the webhook route is not held to the per-address request limit, because the vendor sends every delivery from one address and never retries a refused one', () => {
  let app: INestApplication;
  const applyDelivery = jest.fn(async () => undefined);

  beforeAll(async () => {
    const mod = await Test.createTestingModule({
      imports: [ThrottlerModule.forRoot(RATE_LIMIT_POLICY)],
      controllers: [DiditWebhookController, ProbeController],
      providers: [
        { provide: APP_GUARD, useClass: HeartbeatThrottlerGuard },
        { provide: AppConfigService, useValue: { diditWebhookSecret: SECRET, kycRequireAml: true } },
        { provide: PrismaService, useValue: { order: { findFirst: jest.fn() } } },
        { provide: Sep12Service, useValue: { applyDelivery } },
        DiditRefusalsService,
      ],
    }).compile();
    app = mod.createNestApplication();
    app.use(
      require('express').json({
        verify: (req: any, _res: unknown, buf: Buffer) => {
          req.rawBody = buf;
        },
      }),
    );
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  function signedRefusal(i: number) {
    const raw = JSON.stringify({
      webhook_type: 'status.updated',
      timestamp: Math.floor(Date.now() / 1000),
      session_id: `sess-${i}`,
      status: 'Declined',
      vendor_data: 'GA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJVSGZ',
      environment: 'sandbox',
    });
    return {
      raw,
      headers: {
        'x-signature': createHmac('sha256', SECRET).update(Buffer.from(raw, 'utf8')).digest('hex'),
        'x-timestamp': String(Math.floor(Date.now() / 1000)),
      },
    };
  }

  it('applies the last of seventy signed deliveries from one address', async () => {
    for (let i = 1; i <= 70; i += 1) {
      const { raw, headers } = signedRefusal(i);
      const res = await request(app.getHttpServer())
        .post('/webhooks/didit')
        .set('content-type', 'application/json')
        .set(headers)
        .send(raw);
      expect(res.status).toBe(200);
    }
    expect(applyDelivery).toHaveBeenCalledTimes(70);
    const last: any = applyDelivery.mock.calls[69];
    expect(last[0].providerRef).toBe('sess-70');
  });

  it('still limits another route from the same address, through the same guard', async () => {
    const codes: number[] = [];
    for (let i = 0; i < 65; i += 1) {
      codes.push((await request(app.getHttpServer()).get('/probe')).status);
    }
    expect(codes.slice(0, 60).every((c) => c === 200)).toBe(true);
    expect(codes[64]).toBe(429);
  });
});
