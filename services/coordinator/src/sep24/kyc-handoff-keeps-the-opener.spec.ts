import { readFileSync } from 'node:fs';
import { join } from 'node:path';

type AnchorClass = 'same_origin' | 'app_literal' | 'new_window' | 'unclassified';

function classify(tag: string): AnchorClass {
  const href = /\shref="([^"]*)"/.exec(tag)?.[1] ?? '';
  if (/^\$\{escapeHtml\(this\.formAction\(/.test(href) || /^\/sep24\//.test(href)) return 'same_origin';
  if (href === 'https://app.lolipay.app') return 'app_literal';
  if (/^\$\{/.test(href) && tag.includes('target="_blank"') && tag.includes('rel="noopener"')) return 'new_window';
  return 'unclassified';
}

describe('the identity hand-off must not navigate the popup off this origin', () => {
  const sources = ['sep24.service.ts', 'interactive-error.filter.ts'].map((f) => readFileSync(join(__dirname, f), 'utf8'));
  const raw = sources.reduce((n, s) => n + (s.match(/<a /g) ?? []).length, 0);
  const tags = sources.flatMap((s) => s.match(/<a\s[^>]*>/g) ?? []);
  const byClass = (c: AnchorClass) => tags.filter((t) => classify(t) === c);

  it('sees every anchor the popup and the public page can render, by two counts that agree', () => {
    expect(raw).toBe(11);
    expect(tags).toHaveLength(raw);
  });

  it('puts every anchor in exactly one named class, so a new anchor fails here until it is classified', () => {
    expect(byClass('unclassified')).toEqual([]);
    expect(byClass('same_origin')).toHaveLength(4);
    expect(byClass('app_literal')).toHaveLength(5);
    expect(byClass('new_window')).toHaveLength(2);
  });

  it('opens every link that leaves this origin through a computed address in a new window, because the provider sets its own COOP', () => {
    const vendor = tags.filter((t) => t.includes('class="btn"'));
    expect(vendor).toHaveLength(1);
    expect(classify(vendor[0])).toBe('new_window');
    for (const a of byClass('new_window')) {
      expect(a).toContain('target="_blank"');
      expect(a).toContain('rel="noopener"');
    }
  });

  it('lets the same-origin links navigate in place, since a link on this origin cannot hand the popup to a COOP-setting one', () => {
    for (const a of byClass('same_origin')) expect(a).not.toContain('target=');
  });
});
