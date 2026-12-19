import 'reflect-metadata';
import { Reflector } from '@nestjs/core';
import { RolesGuard } from './roles.guard';
import { Roles, RolesUntilResolverSet } from './roles.decorator';

class Fixture {
  @Roles('resolver')
  @RolesUntilResolverSet('admin')
  resolve() {}

  @Roles('admin', 'resolver')
  both() {}

  @Roles('admin')
  adminOnly() {}

  @Roles('user', 'lp', 'admin')
  existing() {}

  noList() {}
}

function admits(role: string, method: keyof Fixture, resolverAddress?: string, withCfg = true): boolean {
  const guard = new RolesGuard(new Reflector(), withCfg ? ({ resolverAddress } as any) : undefined);
  return guard.canActivate({
    getHandler: () => Fixture.prototype[method],
    getClass: () => Fixture,
    switchToHttp: () => ({ getRequest: () => ({ user: { role } }) }),
  } as any);
}

describe('RolesGuard and the resolver role', () => {
  it('admits the resolver only where the route names it', () => {
    expect(admits('resolver', 'resolve', 'GR')).toBe(true);
    expect(admits('resolver', 'both', 'GR')).toBe(true);
    expect(admits('resolver', 'adminOnly', 'GR')).toBe(false);
    expect(admits('resolver', 'existing', 'GR')).toBe(false);
  });

  it('refuses the resolver on a route that has no role list', () => {
    expect(admits('resolver', 'noList', 'GR')).toBe(false);
    expect(admits('user', 'noList', 'GR')).toBe(true);
  });

  it('keeps the admin on the verdict routes while the setting is unset, and takes it away once set', () => {
    expect(admits('admin', 'resolve', undefined)).toBe(true);
    expect(admits('admin', 'resolve', '')).toBe(true);
    expect(admits('admin', 'resolve', 'GR')).toBe(false);
  });

  it('adds no extra admission when no config is wired, so a missing config cannot reopen the admin\'s verdict routes', () => {
    expect(admits('admin', 'resolve', 'GR', false)).toBe(false);
  });

  it('does not let the until-set admission leak to other roles', () => {
    expect(admits('user', 'resolve', undefined)).toBe(false);
    expect(admits('lp', 'resolve', undefined)).toBe(false);
  });
});
