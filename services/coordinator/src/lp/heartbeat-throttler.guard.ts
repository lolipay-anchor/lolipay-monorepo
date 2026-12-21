import { Inject, Injectable } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { ThrottlerGuard } from '@nestjs/throttler';
import { AppConfigService } from '../config/app-config.service';
import { jwtVerifyOptions } from '../auth/jwt-options';
import { PrismaService } from '../prisma/prisma.service';

export const WALLET_COUNTED_ROUTES = new Set(['POST /lp/heartbeat']);
export const PARTY_COUNTED_ROUTES = new Set([
  'GET /orders/:id',
  'GET /orders/:id/tx/raise-dispute',
  'POST /orders/:id/dispute',
  'POST /orders/:id/dispute-evidence',
  'POST /orders/:id/dispute-statement',
]);
const SUBJECT = /^G[A-Z2-7]{55}$/;
const verifier = new JwtService();

@Injectable()
export class HeartbeatThrottlerGuard extends ThrottlerGuard {
  @Inject(AppConfigService) private cfg!: AppConfigService;
  @Inject(PrismaService) private prisma!: PrismaService;

  protected async getTracker(req: Record<string, any>): Promise<string> {
    const address = await super.getTracker(req);
    const route = `${req.method} ${req.route?.path}`;
    const partyOnly = PARTY_COUNTED_ROUTES.has(route);
    if (!partyOnly && !WALLET_COUNTED_ROUTES.has(route)) return address;
    const header = String(req.headers?.authorization ?? '');
    const token = header.startsWith('Bearer ') ? header.slice(7) : '';
    if (!token) return address;
    try {
      const { sub, cls } = verifier.verify<{ sub?: unknown; cls?: unknown }>(token, jwtVerifyOptions(this.cfg));
      if (cls !== 'session' || typeof sub !== 'string' || !SUBJECT.test(sub)) return address;
      if (partyOnly && !(await this.isParty(String(req.params.id), sub))) return address;
      return `wallet:${sub}`;
    } catch {
      return address;
    }
  }

  private async isParty(orderId: string, wallet: string): Promise<boolean> {
    const order = await this.prisma.order.findFirst({
      where: { id: orderId, OR: [{ userAddress: wallet }, { lp: { stellarAddress: wallet } }] },
      select: { id: true },
    });
    return order !== null;
  }
}
