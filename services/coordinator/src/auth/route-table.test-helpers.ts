import 'reflect-metadata';
import { Reflector } from '@nestjs/core';
import { RolesGuard } from './roles.guard';

export const TABLE_ROLES = ['admin', 'resolver', 'lp', 'user'] as const;

export type RouteRow = {
  route: string;
  guards: string[];
  declared: string[] | null;
  admitted: string[] | 'public';
};

const VERBS = ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'ALL', 'OPTIONS', 'HEAD'];

function modulesOf(root: any): Set<any> {
  const seen = new Set<any>();
  const visit = (m: any) => {
    const mod = m?.module ?? m;
    if (!mod || seen.has(mod)) return;
    seen.add(mod);
    const dyn = m?.module ? m : {};
    for (const i of [...(Reflect.getMetadata('imports', mod) ?? []), ...(dyn.imports ?? [])]) visit(i);
  };
  visit(root);
  return seen;
}

function joined(...parts: string[]): string {
  return '/' + parts.map((p) => p.replace(/^\/+|\/+$/g, '')).filter(Boolean).join('/');
}

export function routeTable(appModule: any, resolverAddress?: string): RouteRow[] {
  const rows: RouteRow[] = [];
  const guard = new RolesGuard(new Reflector(), { resolverAddress } as any);
  for (const mod of modulesOf(appModule)) {
    for (const ctor of Reflect.getMetadata('controllers', mod) ?? []) {
      const base = Reflect.getMetadata('path', ctor) ?? '/';
      for (const name of Object.getOwnPropertyNames(ctor.prototype)) {
        const fn = ctor.prototype[name];
        if (typeof fn !== 'function') continue;
        const sub = Reflect.getMetadata('path', fn);
        const verb = Reflect.getMetadata('method', fn);
        if (sub === undefined || verb === undefined) continue;
        const guards: any[] = [
          ...(Reflect.getMetadata('__guards__', ctor) ?? []),
          ...(Reflect.getMetadata('__guards__', fn) ?? []),
        ];
        const names = guards.map((g) => (typeof g?.prototype?.handleRequest === 'function' ? 'jwt' : (g?.name ?? String(g))));
        const declared: string[] | null =
          Reflect.getMetadata('roles', fn) ?? Reflect.getMetadata('roles', ctor) ?? null;
        const jwt = names.includes('jwt');
        const roleGuard = names.includes('RolesGuard');
        let admitted: string[] | 'public';
        if (!jwt) admitted = 'public';
        else if (!roleGuard) admitted = [...TABLE_ROLES];
        else {
          admitted = TABLE_ROLES.filter((role) =>
            guard.canActivate({
              getHandler: () => fn,
              getClass: () => ctor,
              switchToHttp: () => ({ getRequest: () => ({ user: { role } }) }),
            } as any),
          );
        }
        for (const p of Array.isArray(sub) ? sub : [sub]) {
          rows.push({
            route: `${VERBS[verb] ?? verb} ${joined(base, p)}`,
            guards: names,
            declared,
            admitted,
          });
        }
      }
    }
  }
  return rows.sort((a, b) => a.route.localeCompare(b.route));
}

export function renderRouteTable(rows: RouteRow[]): string {
  return rows
    .map((r) => {
      const who = r.admitted === 'public' ? 'public' : r.admitted.join(',') || 'nobody';
      const decl = r.declared === null ? '-' : r.declared.join(',') || '(empty)';
      return `${r.route}\tdeclared=${decl}\tadmitted=${who}`;
    })
    .join('\n');
}
