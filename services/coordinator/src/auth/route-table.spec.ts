import { readFileSync, readdirSync, statSync } from 'fs';
import { join } from 'path';
import { AppModule } from '../app.module';
import { renderRouteTable, routeTable } from './route-table';

function sources(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) sources(p, out);
    else if (/\.controller\.ts$/.test(name) || name === 'app.module.ts') out.push(p);
  }
  return out;
}

const fixture = (name: string) => readFileSync(join(__dirname, name), 'utf8').trimEnd();

describe('the route table, generated from the controllers through the real RolesGuard', () => {
  it('finds as many routes as there are route decorators in the controller files', () => {
    const decorators = sources(join(__dirname, '..'))
      .map((f) => (readFileSync(f, 'utf8').match(/^\s*@(Get|Post|Put|Patch|Delete)\(/gm) ?? []).length)
      .reduce((a, b) => a + b, 0);
    expect(decorators).toBeGreaterThan(70);
    expect(routeTable(AppModule).length).toBe(decorators);
  });

  it('with RESOLVER_ADDRESS unset, equals the pinned table', () => {
    expect(renderRouteTable(routeTable(AppModule))).toBe(fixture('route-table.unset.tsv'));
  });

  it('with RESOLVER_ADDRESS set, equals the pinned table', () => {
    expect(renderRouteTable(routeTable(AppModule, 'GRESOLVER'))).toBe(fixture('route-table.set.tsv'));
  });

  const admittedBy = (table: string, who: string) =>
    new Map(
      table.split('\n').map((line) => {
        const [route, , admitted] = line.split('\t');
        const list = admitted.replace('admitted=', '');
        return [route, list === 'public' ? 'public' : list.split(',').filter((r) => r === who).join()];
      }),
    );

  it.each(['admin', 'lp', 'user'])(
    'with RESOLVER_ADDRESS unset, the %s is admitted exactly where it was before the resolver role existed',
    (who) => {
      const before = admittedBy(fixture('route-table.before.tsv'), who);
      const after = admittedBy(renderRouteTable(routeTable(AppModule)), who);
      for (const [route, was] of before) expect([route, after.get(route)]).toEqual([route, was]);
      expect([...after.keys()].filter((r) => !before.has(r))).toEqual(['GET /admin/me']);
    },
  );

  it('with RESOLVER_ADDRESS set, the resolver reaches exactly the routes of the table in ADR 0063', () => {
    const rows = routeTable(AppModule, 'GRESOLVER');
    const reached = rows.filter((r) => r.admitted !== 'public' && r.declared && r.admitted.includes('resolver')).map((r) => r.route);
    expect(reached).toEqual([
      'GET /admin/me',
      'GET /admin/orders',
      'GET /admin/orders/:id/risk',
      'GET /orders/:id/dispute-evidence',
      'GET /orders/:id/proof',
      'GET /orders/:id/slash-state',
      'GET /orders/:id/tx/raise-dispute',
      'GET /orders/:id/tx/resolve',
      'GET /orders/:id/tx/slash',
    ]);
    const open = rows.filter((r) => r.admitted !== 'public' && !r.declared && r.admitted.includes('resolver'));
    expect(open.map((r) => r.route).sort()).toEqual([
      'DELETE /customer/:account',
      'GET /customer',
      'GET /sep24/transaction',
      'GET /sep24/transactions',
      'POST /quotes',
      'POST /sep24/transactions/deposit/interactive',
      'POST /sep24/transactions/withdraw/interactive',
      'PUT /customer',
    ]);
  });

  it('with RESOLVER_ADDRESS set, the console admin loses exactly the two verdict routes', () => {
    const lost = routeTable(AppModule)
      .filter((u) => u.admitted !== 'public' && u.admitted.includes('admin'))
      .filter((u) => {
        const s = routeTable(AppModule, 'GRESOLVER').find((r) => r.route === u.route)!;
        return s.admitted === 'public' || !s.admitted.includes('admin');
      })
      .map((r) => r.route);
    expect(lost).toEqual(['GET /orders/:id/tx/resolve', 'GET /orders/:id/tx/slash']);
  });
});
