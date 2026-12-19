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
});
