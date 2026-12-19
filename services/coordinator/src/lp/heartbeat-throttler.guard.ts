import { Inject, Injectable } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { ThrottlerGuard } from '@nestjs/throttler';
import { AppConfigService } from '../config/app-config.service';
import { jwtVerifyOptions } from '../auth/jwt-options';

const HEARTBEAT_PATH = '/lp/heartbeat';
const SUBJECT = /^G[A-Z2-7]{55}$/;
const verifier = new JwtService();

@Injectable()
export class HeartbeatThrottlerGuard extends ThrottlerGuard {
  @Inject(AppConfigService) private cfg!: AppConfigService;

  protected async getTracker(req: Record<string, any>): Promise<string> {
    const path = String(req.originalUrl ?? req.url ?? '').split('?')[0];
    if (req.method !== 'POST' || !path.endsWith(HEARTBEAT_PATH)) return req.ip;
    const header = String(req.headers?.authorization ?? '');
    const token = header.startsWith('Bearer ') ? header.slice(7) : '';
    if (!token) return req.ip;
    try {
      const payload = verifier.verify<{ sub?: unknown }>(token, jwtVerifyOptions(this.cfg));
      return typeof payload.sub === 'string' && SUBJECT.test(payload.sub) ? `wallet:${payload.sub}` : req.ip;
    } catch {
      return req.ip;
    }
  }
}
