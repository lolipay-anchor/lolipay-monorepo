import { Controller, Get, INestApplication } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { ThrottlerModule } from '@nestjs/throttler';
import { HeartbeatThrottlerGuard } from '../lp/heartbeat-throttler.guard';
import { AppConfigService } from './app-config.service';
import { PrismaService } from '../prisma/prisma.service';
import request from 'supertest';

@Controller('probe')
class ProbeController {
  @Get()
  get() {
    return 'ok';
  }
}

describe('characterisation: the 429 body of the coordinator limiter, which the apps replace with their own sentence', () => {
  let app: INestApplication;

  beforeAll(async () => {
    const mod = await Test.createTestingModule({
      imports: [ThrottlerModule.forRoot([{ ttl: 60000, limit: 1 }])],
      controllers: [ProbeController],
      providers: [{ provide: APP_GUARD, useClass: HeartbeatThrottlerGuard }, { provide: AppConfigService, useValue: {} }, { provide: PrismaService, useValue: {} }],
    }).compile();
    app = mod.createNestApplication();
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it('carries a message that starts with ThrottlerException, which is the rule frontend/packages/api-client/src/http.ts matches', async () => {
    await request(app.getHttpServer()).get('/probe').expect(200);
    const res = await request(app.getHttpServer()).get('/probe').expect(429);
    expect(res.body.statusCode).toBe(429);
    expect(typeof res.body.message).toBe('string');
    expect(res.body.message).toMatch(/^ThrottlerException/);
  });
});
