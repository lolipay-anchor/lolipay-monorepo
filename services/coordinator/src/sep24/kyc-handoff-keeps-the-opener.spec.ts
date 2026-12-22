import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

type AnchorClass = 'same_origin' | 'new_window' | 'unclassified';

const OPENS_NEW_WINDOW = /\btarget="_blank"/;
const NOOPENER = /\brel="[^"]*\bnoopener\b[^"]*"/;

function classify(tag: string): AnchorClass {
  const href = /\shref="([^"]*)"/.exec(tag)?.[1] ?? '';
  if (/^\$\{escapeHtml\(this\.formAction\(/.test(href) || /^\/sep24\//.test(href)) return 'same_origin';
  const leaves = href === 'https://app.lolipay.app' || /^\$\{/.test(href);
  if (leaves && OPENS_NEW_WINDOW.test(tag) && NOOPENER.test(tag)) return 'new_window';
  return 'unclassified';
}

describe('the identity hand-off must not navigate the popup off this origin', () => {
  const files = readdirSync(__dirname).filter((f) => f.endsWith('.ts') && !f.endsWith('.spec.ts') && !f.endsWith('.e2e-spec.ts'));
  const sources = files.map((f) => ({ f, text: readFileSync(join(__dirname, f), 'utf8') }));
  const withAnchors = sources.filter((s) => /<a\b/i.test(s.text)).map((s) => s.f).sort();
  const raw = sources.reduce((n, s) => n + (s.text.match(/<a\b/gi) ?? []).length, 0);
  const tags = sources.flatMap((s) => s.text.match(/<a\s[^>]*>/gi) ?? []);
  const byClass = (c: AnchorClass) => tags.filter((t) => classify(t) === c);

  it('finds anchors in exactly the source files that hold them, so an anchor in a new file fails here', () => {
    expect(withAnchors).toEqual(['interactive-error.filter.ts', 'sep24.service.ts']);
  });

  it('sees every anchor in those files, by two counts that agree', () => {
    expect(raw).toBe(11);
    expect(tags).toHaveLength(raw);
  });

  it('puts every anchor in exactly one named class, so a new anchor fails here until it is classified', () => {
    expect(byClass('unclassified')).toEqual([]);
    expect(byClass('same_origin')).toHaveLength(4);
    expect(byClass('new_window')).toHaveLength(7);
  });

  it('opens every link that leaves this origin in a new window, because the provider sets its own COOP', () => {
    const vendor = tags.filter((t) => t.includes('class="btn"'));
    expect(vendor).toHaveLength(1);
    expect(classify(vendor[0])).toBe('new_window');
    expect(tags.filter((t) => t.includes('href="https://app.lolipay.app"'))).toHaveLength(5);
    expect(byClass('new_window').every((t) => OPENS_NEW_WINDOW.test(t) && NOOPENER.test(t))).toBe(true);
  });

  it('lets the same-origin links navigate in place, since a link on this origin cannot hand the popup to a COOP-setting one', () => {
    for (const a of byClass('same_origin')) expect(a).not.toContain('target=');
  });
});
