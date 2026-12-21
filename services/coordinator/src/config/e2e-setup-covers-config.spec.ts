import { readFileSync } from 'fs';
import { join } from 'path';

const root = join(__dirname, '../..');
const text = (file: string) => readFileSync(join(root, file), 'utf8');
const SHARED = 'test/outside-settings.ts';

const SHELL_MAY_DECIDE = new Set([
  'DATABASE_URL', 'JWT_SECRET', 'JWT_TTL_SECONDS', 'AUTH_CHALLENGE_TTL_SECONDS', 'ADMIN_ADDRESSES',
  'STELLAR_RPC_URL', 'STELLAR_NETWORK_PASSPHRASE', 'STAKING_CONTRACT_ID', 'ESCROW_CONTRACT_ID',
  'PRICE_STALE_SECONDS', 'PRICE_DEVIATION_MAX_BPS', 'PLATFORM_WALLET', 'USDC_ASSET_CODE', 'USDC_ASSET_ISSUER',
  'MINIO_ENDPOINT', 'MINIO_PORT', 'MINIO_USE_SSL', 'MINIO_ACCESS_KEY', 'MINIO_SECRET_KEY', 'MINIO_BUCKET',
]);

function assignments(file: string): Map<string, string> {
  return new Map([...text(file).matchAll(/^process\.env\.([A-Z][A-Z0-9_]+)\s*=([^;]*);/gm)].map((m) => [m[1], m[2]]));
}

describe('the test setups decide every setting the production config reads', () => {
  const read = [
    ...new Set(
      [...text('src/config/app-config.service.ts').matchAll(/(?:\.get(?:OrThrow)?(?:<[^>]*>)?|\.req|\.contractId)\('([A-Z][A-Z0-9_]+)'/g)].map((m) => m[1]),
    ),
  ];
  const setups = [
    { name: 'unit', own: 'src/jest-setup.ts', files: JSON.parse(text('package.json')).jest.setupFiles as string[] },
    { name: 'e2e', own: 'test/e2e-setup.ts', files: JSON.parse(text('test/jest-e2e.json')).setupFiles as string[] },
  ];

  it('reads some settings, so the checks below are not vacuous', () => {
    expect(read.length).toBeGreaterThan(40);
    expect(read).toEqual(expect.arrayContaining(['STELLAR_RPC_URL', 'JWT_SECRET', 'RESEND_API_KEY', 'DIDIT_API_KEY']));
  });

  it.each(setups)('$name: loads the shared settings file', ({ files }) => {
    expect(files.some((f) => f.endsWith(SHARED))).toBe(true);
  });

  it.each(setups)('$name: every setting is assigned, and all but the listed ones with a plain value the shell and the settings file cannot change', ({ own, files }) => {
    const effective = new Map([...assignments(own), ...(files.some((f) => f.endsWith(SHARED)) ? assignments(SHARED) : [])]);
    expect(read.filter((name) => !effective.has(name))).toEqual([]);
    expect(read.filter((name) => !SHELL_MAY_DECIDE.has(name) && /process\.env/.test(effective.get(name) ?? ''))).toEqual([]);
  });

  it.each([
    { name: 'unit', base: 'src', files: JSON.parse(text('package.json')).jest.setupFiles as string[] },
    { name: 'e2e', base: '.', files: JSON.parse(text('test/jest-e2e.json')).setupFiles as string[] },
  ])('$name: no other setup file assigns a name the shared file decides', ({ base, files }) => {
    const shared = new Set(assignments(SHARED).keys());
    const others = files
      .map((f) => join(base, f.replace('<rootDir>/', '')))
      .filter((f) => !f.endsWith(SHARED));
    expect(others.length).toBeGreaterThan(0);
    const clashes = others.flatMap((f) => [...assignments(f).keys()].filter((n) => shared.has(n)).map((n) => `${f}: ${n}`));
    expect(clashes).toEqual([]);
  });

  it.each([
    { name: 'unit', base: 'src', files: JSON.parse(text('package.json')).jest.setupFiles as string[] },
    { name: 'e2e', base: '.', files: JSON.parse(text('test/jest-e2e.json')).setupFiles as string[] },
  ])('$name: running the listed setup files leaves every other setting at the shared value', ({ base, files }) => {
    const saved = { ...process.env };
    const run = (paths: string[]) => {
      for (const name of read) process.env[name] = 'from-the-shell';
      jest.isolateModules(() => paths.forEach((p) => require(join(root, p))));
      return Object.fromEntries(read.filter((n) => !SHELL_MAY_DECIDE.has(n) && n !== 'SEP10_SIGNING_KEY').map((n) => [n, process.env[n]]));
    };
    try {
      const shared = run([SHARED]);
      expect(Object.values(shared)).not.toContain('from-the-shell');
      expect(run(files.map((f) => join(base, f.replace('<rootDir>/', ''))))).toEqual(shared);
    } finally {
      for (const name of Object.keys(process.env)) if (!(name in saved)) delete process.env[name];
      Object.assign(process.env, saved);
    }
  });

  it('keeps the shared settings file out of the production build', () => {
    const build = JSON.parse(text('tsconfig.json'));
    expect(build.exclude).toContain('test');
    expect(build.compilerOptions.rootDir).toBe('./src');
  });
});
