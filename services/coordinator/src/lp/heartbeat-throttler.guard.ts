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
    const address = await super.getTracker(req);
    if (req.method !== 'POST' || req.route?.path !== HEARTBEAT_PATH) return address;
    const header = String(req.headers?.authorization ?? '');
    const token = header.startsWith('Bearer ') ? header.slice(7) : '';
    if (!token) return address;
    try {
      const payload = verifier.verify<{ sub?: unknown; cls?: unknown }>(token, jwtVerifyOptions(this.cfg));
      return payload.cls === 'session' && typeof payload.sub === 'string' && SUBJECT.test(payload.sub)
        ? `wallet:${payload.sub}`
        : address;
    } catch {
      return address;
    }
  }
}
