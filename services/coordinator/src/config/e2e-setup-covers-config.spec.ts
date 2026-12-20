import { readFileSync } from 'fs';
import { join } from 'path';

const root = join(__dirname, '../..');
const text = (file: string) => readFileSync(join(root, file), 'utf8');
const SHARED = 'test/outside-settings.ts';

describe('the test setups decide every setting the production config reads', () => {
  const read = [...new Set([...text('src/config/app-config.service.ts').matchAll(/\.get(?:OrThrow)?(?:<[^>]*>)?\('([A-Z][A-Z0-9_]+)'/g)].map((m) => m[1]))];
  const assignedIn = (file: string) => new Set([...text(file).matchAll(/process\.env\.([A-Z][A-Z0-9_]+)\s*=/g)].map((m) => m[1]));
  const setups = [
    { name: 'unit', own: 'src/jest-setup.ts', files: JSON.parse(text('package.json')).jest.setupFiles as string[] },
    { name: 'e2e', own: 'test/e2e-setup.ts', files: JSON.parse(text('test/jest-e2e.json')).setupFiles as string[] },
  ];

  it('reads some settings, so the checks below are not vacuous', () => {
    expect(read.length).toBeGreaterThan(30);
  });

  it.each(setups)('$name: loads the shared settings file', ({ files }) => {
    expect(files.some((f) => f.endsWith(SHARED))).toBe(true);
  });

  it.each(setups)('$name: no setting the config reads is left to the machine settings file or the shell', ({ own, files }) => {
    const assigned = new Set([...assignedIn(own), ...(files.some((f) => f.endsWith(SHARED)) ? assignedIn(SHARED) : [])]);
    expect(read.filter((name) => !assigned.has(name))).toEqual([]);
  });

  it('keeps the shared settings file out of the production build', () => {
    const build = JSON.parse(text('tsconfig.json'));
    expect(build.exclude).toContain('test');
    expect(build.compilerOptions.rootDir).toBe('./src');
  });
});
