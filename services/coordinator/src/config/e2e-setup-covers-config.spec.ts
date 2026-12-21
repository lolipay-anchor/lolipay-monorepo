import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join, resolve } from 'path';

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

  const runSetups = (paths: string[]) => {
    const saved = { ...process.env };
    const run = (list: string[]) => {
      for (const name of read) process.env[name] = 'from-the-shell';
      let afterShared: string | undefined;
      jest.isolateModules(() =>
        list.forEach((p) => {
          try {
            require(resolve(root, p));
          } catch (error) {
            throw new Error(`setup file ${p} could not be loaded: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
          }
          if (p.endsWith(SHARED)) afterShared = process.env.SEP10_SIGNING_KEY;
        }),
      );
      if (list.length === 1) expect(process.env.SEP10_SIGNING_KEY).not.toBe('from-the-shell');
      return Object.fromEntries(
        read
          .filter((n) => !SHELL_MAY_DECIDE.has(n))
          .map((n) => [n, n === 'SEP10_SIGNING_KEY' && process.env[n] === afterShared ? 'kept as the shared file set it' : process.env[n]]),
      );
    };
    try {
      return { shared: run([SHARED]), all: run(paths) };
    } finally {
      for (const name of Object.keys(process.env)) if (!(name in saved)) delete process.env[name];
      Object.assign(process.env, saved);
    }
  };

  it.each([
    { name: 'unit', base: 'src', files: JSON.parse(text('package.json')).jest.setupFiles as string[] },
    { name: 'e2e', base: '.', files: JSON.parse(text('test/jest-e2e.json')).setupFiles as string[] },
  ])('$name: running the listed setup files leaves every other setting at the shared value', ({ base, files }) => {
    const { shared, all } = runSetups(files.map((f) => join(base, f.replace('<rootDir>/', ''))));
    expect(Object.values(shared)).not.toContain('from-the-shell');
    expect(all).toEqual(shared);
  });

  it('sees a later setup file fix the signing key through Object.assign', () => {
    const dir = mkdtempSync(join(tmpdir(), 'setup-probe-'));
    const probe = join(dir, 'probe.js');
    writeFileSync(probe, "Object.assign(process.env, { SEP10_SIGNING_KEY: 'SFIXEDKEYFORPROBE' });\n");
    try {
      const { shared, all } = runSetups([SHARED, probe]);
      expect(all).not.toEqual(shared);
      expect(all.SEP10_SIGNING_KEY).toBe('SFIXEDKEYFORPROBE');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('names the setup file and the error when a listed file cannot be loaded', () => {
    expect(() => runSetups([SHARED, 'test/no-such-setup-file.ts'])).toThrow(/setup file test\/no-such-setup-file\.ts could not be loaded: .*Cannot find module/);
  });

  it('keeps the shared settings file out of the production build', () => {
    const build = JSON.parse(text('tsconfig.json'));
    expect(build.exclude).toContain('test');
    expect(build.compilerOptions.rootDir).toBe('./src');
  });
});
