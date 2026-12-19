import { CanActivate, ExecutionContext, Injectable, Optional } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AppConfigService } from '../config/app-config.service';

@Injectable()
export class RolesGuard implements CanActivate {
  constructor(
    private reflector: Reflector,
    @Optional() private cfg?: AppConfigService,
  ) {}

  canActivate(ctx: ExecutionContext): boolean {
    const targets = [ctx.getHandler(), ctx.getClass()];
    const roles = this.reflector.getAllAndOverride<string[]>('roles', targets);
    const { user } = ctx.switchToHttp().getRequest();
    if (user?.role === 'resolver') return !!roles?.includes('resolver');
    if (!roles?.length) return true;
    const untilSet =
      this.cfg && !this.cfg.resolverAddress
        ? (this.reflector.getAllAndOverride<string[]>('rolesUntilResolverSet', targets) ?? [])
        : [];
    return !!user && [...roles, ...untilSet].includes(user.role);
  }
}
