import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { Keypair } from '@stellar/stellar-sdk';
import { bootAuthApp, sessionToken, anchorToken } from './auth-test-helpers';

const OPENED_TO_ANCHOR_TOKENS = [
  '/customer',
  '/sep24/transactions',
  '/sep24/transaction',
  '/sep24/transactions/deposit/interactive',
];

const SAMPLE: Record<string, string> = {
  ':id': '00000000-0000-4000-8000-000000000000',
  ':account': 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF',
};

type Route = { method: string; path: string };

function routesOf(app: INestApplication): Route[] {
  const express: any = app.getHttpAdapter().getInstance();
  const stack = express.router?.stack ?? express._router?.stack;
  if (!stack) {
    throw new Error('the express router moved; this test cannot enumerate routes and must not pass');
  }
  const found: Route[] = [];
  for (const layer of stack) {
    if (!layer.route) continue;
    const path: string = layer.route.path;
    const methods = layer.route.methods
      ? Object.keys(layer.route.methods).filter((m) => layer.route.methods[m])
      : Object.keys(layer.route.stack?.[0]?.method ? { [layer.route.stack[0].method]: true } : {});
    for (const method of methods) found.push({ method: method.toUpperCase(), path });
  }
  return found;
}

function concrete(path: string): string {
  return path
    .split('/')
    .map((seg) => (seg.startsWith(':') ? (SAMPLE[`:${seg.slice(1)}`] ?? SAMPLE[seg] ?? 'x') : seg))
    .join('/');
}

function opened(path: string): boolean {
  return OPENED_TO_ANCHOR_TOKENS.some((p) => path === p || path.startsWith(`${p}/`));
}

describe('an anchor token is refused everywhere a session token is admitted', () => {

  let app: INestApplication;
  let routes: Route[];
  let session: string;
  let anchor: string;

  beforeAll(async () => {
    app = await bootAuthApp();
    const kp = Keypair.random();
    session = await sessionToken(app, kp);
    anchor = await anchorToken(app, kp);
    routes = routesOf(app);
  }, 60_000);

  afterAll(async () => {
    await app.close();
  });

  it('found the application routes rather than an empty list', () => {
    expect(routes.length).toBeGreaterThanOrEqual(50);
  });

  it('refuses the anchor token on every route the session token reaches', async () => {
    const admitted: Route[] = [];
    const refusedToBoth: Route[] = [];
    const leaked: string[] = [];

    for (const route of routes) {
      const url = concrete(route.path);
      const verb = route.method.toLowerCase() as 'get' | 'post' | 'put' | 'delete' | 'patch';
      if (!['get', 'post', 'put', 'delete', 'patch'].includes(verb)) continue;

      const anonymous = await (request(app.getHttpServer()) as any)[verb](url);
      if (anonymous.status !== 401 && anonymous.status !== 403) continue;

      const withSession = await (request(app.getHttpServer()) as any)
        [verb](url)
        .set('Authorization', `Bearer ${session}`);
      const sessionAdmitted = withSession.status !== 401 && withSession.status !== 403;
      if (sessionAdmitted) admitted.push(route);
      else refusedToBoth.push(route);

      const withAnchor = await (request(app.getHttpServer()) as any)
        [verb](url)
        .set('Authorization', `Bearer ${anchor}`);
      const anchorRefused = withAnchor.status === 401 || withAnchor.status === 403;
      if (!anchorRefused && !opened(route.path)) {
        const note = sessionAdmitted ? '' : ' (a session token is refused here too)';
        leaked.push(`${route.method} ${route.path}${note} -> ${withAnchor.status}`);
      }
    }

    expect(leaked).toEqual([]);
    expect(admitted.length).toBeGreaterThanOrEqual(5);
    expect(admitted.length + refusedToBoth.length).toBeGreaterThanOrEqual(45);
    for (const named of ['/admin/config', '/orders', '/customer', '/lp/assignments', '/webhooks/didit']) {
      expect(routes.some((r) => r.path === named)).toBe(true);
    }
  }, 180_000);
});

const RESOLVER_REACHES = new Set([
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

const ANSWERS_401_WITH_OWN_CREDENTIAL = [
  'GET /sep24/interactive/:id',
  'GET /sep24/interactive/:id/fund-tx',
  'GET /sep24/interactive/:id/fund.js',
  'GET /sep24/interactive/:id/release-tx',
  'GET /sep24/interactive/:id/release.js',
  'POST /sep24/interactive/:id/amount',
  'POST /sep24/interactive/:id/identity',
  'POST /sep24/interactive/:id/paid',
  'POST /webhooks/didit',
];

const NO_ROLE_LIST_ROUTES = new Set([
  'DELETE /customer/:account',
  'GET /customer',
  'GET /sep24/transaction',
  'GET /sep24/transactions',
  'POST /quotes',
  'POST /sep24/transactions/deposit/interactive',
  'POST /sep24/transactions/withdraw/interactive',
  'PUT /customer',
]);

describe('a resolver session is refused by the guard on every route the ADR 0063 table does not give it', () => {
  let app: INestApplication;
  let routes: Route[];
  let resolver: string;
  const kp = Keypair.random();

  beforeAll(async () => {
    process.env.RESOLVER_ADDRESS = kp.publicKey();
    app = await bootAuthApp();
    resolver = await sessionToken(app, kp);
    routes = routesOf(app);
  }, 60_000);

  afterAll(async () => {
    delete process.env.RESOLVER_ADDRESS;
    await app.close();
  });

  it('refuses it everywhere else, including the routes with no role list that the table must name', async () => {
    const admittedByGuard: string[] = [];
    const answered401: string[] = [];
    let probed = 0;
    for (const route of routes) {
      const verb = route.method.toLowerCase() as 'get' | 'post' | 'put' | 'delete' | 'patch';
      if (!['get', 'post', 'put', 'delete', 'patch'].includes(verb)) continue;
      const url = concrete(route.path);
      const anonymous = await (request(app.getHttpServer()) as any)[verb](url);
      if (anonymous.status !== 401 && anonymous.status !== 403) continue;
      probed += 1;
      const res = await (request(app.getHttpServer()) as any)[verb](url).set('Authorization', `Bearer ${resolver}`);
      if (res.status === 401) answered401.push(`${route.method} ${route.path}`);
      const guardRefused = res.status === 401 || (res.status === 403 && res.body?.message === 'Forbidden resource');
      if (!guardRefused) admittedByGuard.push(`${route.method} ${route.path}`);
    }
    expect(probed).toBeGreaterThanOrEqual(45);
    expect(answered401.sort()).toEqual(ANSWERS_401_WITH_OWN_CREDENTIAL);
    const allowed = new Set([...RESOLVER_REACHES, ...NO_ROLE_LIST_ROUTES]);
    expect(admittedByGuard.filter((r) => !allowed.has(r))).toEqual([]);
    for (const r of RESOLVER_REACHES) expect(admittedByGuard).toContain(r);
  }, 180_000);
});
