import { readFileSync } from 'fs';
import { join } from 'path';

describe('the e2e setup decides every setting the production config reads', () => {
  const config = readFileSync(join(__dirname, 'app-config.service.ts'), 'utf8');
  const setup = readFileSync(join(__dirname, '../../test/e2e-setup.ts'), 'utf8');
  const read = [...new Set([...config.matchAll(/\.get(?:OrThrow)?(?:<[^>]*>)?\('([A-Z][A-Z0-9_]+)'/g)].map((m) => m[1]))];
  const assigned = new Set([...setup.matchAll(/process\.env\.([A-Z][A-Z0-9_]+)\s*=/g)].map((m) => m[1]));

  it('reads some settings, so the check below is not vacuous', () => {
    expect(read.length).toBeGreaterThan(30);
  });

  it('assigns every one of them in test/e2e-setup.ts, so neither the machine settings file nor the shell can change an e2e run', () => {
    expect(read.filter((name) => !assigned.has(name))).toEqual([]);
  });
});
