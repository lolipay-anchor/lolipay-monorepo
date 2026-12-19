import { Inject, Injectable } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { ThrottlerGuard } from '@nestjs/throttler';
import { AppConfigService } from '../config/app-config.service';
import { jwtVerifyOptions } from '../auth/jwt-options';

export const WALLET_COUNTED_ROUTES = new Set([
  'POST /lp/heartbeat',
  'POST /orders/:id/dispute',
  'POST /orders/:id/dispute-evidence',
]);
const SUBJECT = /^G[A-Z2-7]{55}$/;
const verifier = new JwtService();

@Injectable()
export class HeartbeatThrottlerGuard extends ThrottlerGuard {
  @Inject(AppConfigService) private cfg!: AppConfigService;

  protected async getTracker(req: Record<string, any>): Promise<string> {
    const address = await super.getTracker(req);
    if (!WALLET_COUNTED_ROUTES.has(`${req.method} ${req.route?.path}`)) return address;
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
