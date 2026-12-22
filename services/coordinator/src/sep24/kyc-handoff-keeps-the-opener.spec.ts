import { readdirSync, readFileSync } from 'node:fs';
import { join, sep } from 'node:path';

type AnchorClass = 'same_origin' | 'new_window' | 'unclassified';

const OPENS_NEW_WINDOW = /\starget="_blank"/;
const NOOPENER = /\srel="(?:[^"]*\s)?noopener(?:\s[^"]*)?"/;

function classify(tag: string): AnchorClass {
  const href = /\shref="([^"]*)"/.exec(tag)?.[1] ?? '';
  if (/^\$\{escapeHtml\(this\.formAction\(/.test(href) || /^\/sep24\//.test(href)) return 'same_origin';
  const leaves = href === 'https://app.lolipay.app' || /^\$\{/.test(href);
  if (leaves && OPENS_NEW_WINDOW.test(tag) && NOOPENER.test(tag)) return 'new_window';
  return 'unclassified';
}

describe('every anchor in the non-spec source under src/sep24 carries the attributes its class requires', () => {
  const files = readdirSync(__dirname, { recursive: true })
    .map(String)
    .filter((f) => f.endsWith('.ts') && !f.endsWith('.spec.ts') && !f.endsWith('.e2e-spec.ts') && !f.split(sep).includes('__snapshots__'));
  const sources = files.map((f) => ({ f, text: readFileSync(join(__dirname, f), 'utf8') }));
  const withAnchors = sources.filter((s) => /<a(?=[\s\\])/i.test(s.text)).map((s) => s.f).sort();
  const raw = sources.reduce((n, s) => n + (s.text.match(/<a(?=[\s\\])/gi) ?? []).length, 0);
  const tags = sources.flatMap((s) => s.text.match(/<a\s[^>]*>/gi) ?? []);
  const byClass = (c: AnchorClass) => tags.filter((t) => classify(t) === c);

  it('finds anchors in exactly these non-spec source files under src/sep24 and its subdirectories, so a new anchor there fails here', () => {
    expect(withAnchors).toEqual(['interactive-error.filter.ts', 'sep24.service.ts']);
  });

  it('counts the anchors in those files two ways, and the two counts agree', () => {
    expect(raw).toBe(11);
    expect(tags).toHaveLength(raw);
  });

  it('puts every anchor tag in exactly one named class, so a new one fails here until it is classified', () => {
    expect(byClass('unclassified')).toEqual([]);
    expect(byClass('same_origin')).toHaveLength(4);
    expect(byClass('new_window')).toHaveLength(7);
  });

  it('gives every link that leaves this origin target="_blank" and a noopener rel, and the Didit link is one of them', () => {
    const vendor = tags.filter((t) => t.includes('class="btn"'));
    expect(vendor).toHaveLength(1);
    expect(classify(vendor[0])).toBe('new_window');
    expect(tags.filter((t) => t.includes('href="https://app.lolipay.app"'))).toHaveLength(5);
  });

  it('gives the same-origin links no target attribute', () => {
    for (const a of byClass('same_origin')) expect(a).not.toContain('target=');
  });
});
