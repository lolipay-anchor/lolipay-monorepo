import { REQUIRED_KYC_FIELDS } from '../kyc/kyc-provider';
import { interactiveScreen, escapeHtml, page, formatFiat, formatUsdc, effectiveIdrPerUsdc, settledRefreshSecs, identityField, formatDeadline, timeTag } from './interactive-page';

const at = (kycStatus: any, screened: boolean, orderStatus: any) =>
  interactiveScreen({ kycStatus, screened, orderStatus });

describe('which screen a depositor sees, decided from facts two tables already hold', () => {
  it('asks for identity when there is no KYC record at all', () => {
    expect(at(null, false, null)).toBe('identity');
  });

  it('asks again when the anchor needs more information', () => {
    expect(at('NEEDS_INFO', false, null)).toBe('identity');
  });

  it('waits while the provider is still deciding', () => {
    expect(at('PROCESSING', false, null)).toBe('waiting_on_identity');
  });

  it('waits when identity passed but the screening has not, which is the Free-KYC shape', () => {
    expect(at('ACCEPTED', false, null)).toBe('waiting_on_identity');
  });

  it('is terminal for a refused identity, and stays terminal whatever else is true', () => {
    expect(at('REJECTED', false, null)).toBe('refused');
    expect(at('REJECTED', true, 'FUNDED')).toBe('refused');
  });

  it('asks for an amount only once a screening actually happened', () => {
    expect(at('ACCEPTED', true, null)).toBe('amount');
  });

  it.each(['CREATED', 'MATCHED', 'AWAITING_ONCHAIN'])(
    'waits on the escrow while the order is %s',
    (status) => {
      expect(at('ACCEPTED', true, status)).toBe('waiting_on_escrow');
    },
  );

  it('shows payment instructions only when the escrow actually holds the USDC', () => {
    expect(at('ACCEPTED', true, 'FUNDED')).toBe('instructions');
  });

  it.each(['FIAT_PAID', 'RELEASED', 'DISPUTED', 'EXPIRED', 'CANCELLED'])(
    'reports %s as settled rather than asking for anything',
    (status) => {
      expect(at('ACCEPTED', true, status)).toBe('settled');
    },
  );

  it('sends a refunded deposit to its own screen when the depositor said they had paid', () => {
    expect(
      interactiveScreen({
        kycStatus: 'ACCEPTED',
        screened: true,
        orderStatus: 'REFUNDED',
        userClaimedPaidAt: new Date(1_800_000_000_000),
      }),
    ).toBe('refunded_claimed');
  });

  it('sends a refunded deposit to a different screen when the depositor never said they had paid', () => {
    expect(
      interactiveScreen({
        kycStatus: 'ACCEPTED',
        screened: true,
        orderStatus: 'REFUNDED',
        userClaimedPaidAt: null,
      }),
    ).toBe('refunded_unclaimed');
  });

  it('never reports a refunded deposit as settled, whichever way the claim went', () => {
    const screen = (claimed: Date | null) =>
      interactiveScreen({ kycStatus: 'ACCEPTED', screened: true, orderStatus: 'REFUNDED', userClaimedPaidAt: claimed });
    expect(screen(new Date(1_800_000_000_000))).not.toBe('settled');
    expect(screen(null)).not.toBe('settled');
  });
});

describe('which screen a withdrawing user sees, which is never the depositor one', () => {
  const w = (orderStatus: any) =>
    interactiveScreen({ kycStatus: 'ACCEPTED', screened: true, orderStatus, flow: 'WITHDRAW' });

  it('waits on the escrow, and shows no button, before a provider is matched', () => {
    expect(w('CREATED')).toBe('waiting_on_escrow');
  });

  it.each(['MATCHED', 'AWAITING_ONCHAIN'])('asks for the funding signature at %s', (status) => {
    expect(w(status)).toBe('sign_funding');
  });

  it('waits for the rupiah at FUNDED, because confirm_and_release refuses that status', () => {
    expect(w('FUNDED')).toBe('waiting_on_fiat');
  });

  it.each([
    [null, true],
    ['NEEDS_INFO', true],
    ['REJECTED', false],
    ['ACCEPTED', false],
  ])('asks for the release signature at FIAT_PAID whatever the identity stands at (%s, screened %s)', (kycStatus: any, screened) => {
    expect(
      interactiveScreen({ kycStatus, screened: screened as boolean, orderStatus: 'FIAT_PAID', flow: 'WITHDRAW' }),
    ).toBe('sign_release');
  });

  it.each(['RELEASED', 'REFUNDED', 'EXPIRED', 'CANCELLED'])('shows how a withdrawal ended at %s whatever the identity stands at', (orderStatus: any) => {
    for (const [kycStatus, screened] of [[null, false], ['NEEDS_INFO', false], ['REJECTED', false], ['ACCEPTED', false], ['ACCEPTED', true]] as const) {
      expect(interactiveScreen({ kycStatus: kycStatus as any, screened, orderStatus, flow: 'WITHDRAW' })).toBe('settled');
    }
  });

  it('shows a disputed withdrawal as a verified person sees it, except to a refused one, who keeps the refusal page', () => {
    const at = (kycStatus: any, screened: boolean) =>
      interactiveScreen({ kycStatus, screened, orderStatus: 'DISPUTED', flow: 'WITHDRAW' });
    expect(at(null, false)).toBe('settled');
    expect(at('NEEDS_INFO', false)).toBe('settled');
    expect(at('ACCEPTED', false)).toBe('settled');
    expect(at('ACCEPTED', true)).toBe('settled');
    expect(at('REJECTED', false)).toBe('refused');
  });

  it.each([null, 'NEEDS_INFO', 'PROCESSING', 'ACCEPTED'])('shows an ended deposit its status and never the identity form, at kyc %s and not screened', (kycStatus) => {
    const d = (orderStatus: any, userClaimedPaidAt: Date | null = null) =>
      interactiveScreen({ kycStatus: kycStatus as any, screened: false, orderStatus, flow: 'TOP_UP', userClaimedPaidAt });
    expect(d('RELEASED')).toBe('settled');
    expect(d('EXPIRED')).toBe('settled');
    expect(d('CANCELLED')).toBe('settled');
    expect(d('DISPUTED')).toBe('settled');
    expect(d('REFUNDED')).toBe('refunded_unclaimed');
    expect(d('REFUNDED', new Date(1_800_000_000_000))).toBe('refunded_claimed');
  });

  it('keeps a refused identity on the refusal page for every ended deposit', () => {
    const d = (orderStatus: any) =>
      interactiveScreen({ kycStatus: 'REJECTED', screened: false, orderStatus, flow: 'TOP_UP' });
    for (const status of ['RELEASED', 'REFUNDED', 'DISPUTED', 'EXPIRED', 'CANCELLED']) expect(d(status)).toBe('refused');
  });

  it('still asks an open deposit at NEEDS_INFO for identity', () => {
    const d = (orderStatus: any) =>
      interactiveScreen({ kycStatus: 'NEEDS_INFO', screened: false, orderStatus, flow: 'TOP_UP' });
    for (const status of ['CREATED', 'MATCHED', 'AWAITING_ONCHAIN', 'FUNDED', 'FIAT_PAID']) expect(d(status)).toBe('identity');
  });

  it('still refuses a refused identity before any other status, and a deposit at FIAT_PAID is not a release', () => {
    expect(interactiveScreen({ kycStatus: 'REJECTED', screened: false, orderStatus: 'FUNDED', flow: 'WITHDRAW' })).toBe('refused');
    expect(interactiveScreen({ kycStatus: 'REJECTED', screened: false, orderStatus: 'FIAT_PAID', flow: 'TOP_UP' })).toBe('refused');
    expect(interactiveScreen({ kycStatus: null, screened: false, orderStatus: 'FIAT_PAID', flow: 'TOP_UP' })).toBe('identity');
  });

  it('asks for the release signature at FIAT_PAID, the one status the escrow accepts it at', () => {
    expect(w('FIAT_PAID')).toBe('sign_release');
  });

  it.each(['RELEASED', 'REFUNDED', 'DISPUTED', 'EXPIRED', 'CANCELLED'])(
    'reports %s as settled, with nothing left to sign',
    (status) => {
      expect(w(status)).toBe('settled');
    },
  );
});

describe('what the page puts on screen cannot be turned into markup', () => {
  it('escapes every character that could open a tag or an attribute', () => {
    expect(escapeHtml(`<script>alert("x")&'`)).toBe(
      '&lt;script&gt;alert(&quot;x&quot;)&amp;&#39;',
    );
  });

  it('escapes a title, so a value that reaches it cannot inject', () => {
    expect(page('<b>hi</b>', '')).toContain('&lt;b&gt;hi&lt;/b&gt;');
    expect(page('<b>hi</b>', '')).not.toContain('<b>hi</b>');
  });

  it('renders nothing for null rather than the word null', () => {
    expect(escapeHtml(null)).toBe('');
    expect(escapeHtml(undefined)).toBe('');
  });

  it('polls only when asked to', () => {
    expect(page('t', '')).not.toContain('http-equiv');
    expect(page('t', '', 10)).toContain('content="10"');
  });
});

describe('formatFiat', () => {
  it('renders rupiah with dot thousands from whatever digits it is given', () => {
    expect(formatFiat('Rp 1.234.567')).toBe('1.234.567');
    expect(formatFiat(200000n)).toBe('200.000');
    expect(formatFiat('')).toBe('');
  });
});

describe('formatDeadline', () => {
  it('renders a UTC instant in Jakarta local time with a literal WIB suffix, in English', () => {
    expect(formatDeadline(1_800_000_000n)).toBe('15 January 2027 at 15:00 WIB');
    expect(formatDeadline(4_000_000_000)).toBe('2 October 2096 at 14:06 WIB');
  });

  it('is stable across the year, because Jakarta never observes daylight saving', () => {
    expect(formatDeadline(Math.floor(Date.UTC(2026, 0, 15, 12, 0, 0) / 1000))).toContain('19:00 WIB');
    expect(formatDeadline(Math.floor(Date.UTC(2026, 6, 15, 12, 0, 0) / 1000))).toContain('19:00 WIB');
  });
});

describe('timeTag', () => {
  it('wraps a human WIB reading around the machine-readable UTC instant', () => {
    expect(timeTag(1_800_000_000n)).toBe(
      '<time datetime="2027-01-15T08:00:00.000Z">15 January 2027 at 15:00 WIB</time>',
    );
  });
});

describe('formatUsdc', () => {
  it.each([
    [1_000_0000000n, '1000'],
    [85_090_000n, '8.509'],
    [10_0000000n, '10'],
    [1n, '0.0000001'],
    [0n, '0'],
  ])('shows %s base units as %s, no trailing zeros and no dangling point', (units, shown) => {
    expect(formatUsdc(units)).toBe(shown);
  });
});

describe('effectiveIdrPerUsdc', () => {
  it.each([
    [16_000_000n, 1_000_0000000n, 16_000n],
    [176_315n, 10_0000000n, 17_632n],
    [1n, 3_0000000n, 0n],
    [1n, 0n, 0n],
  ])('turns %s IDR for %s base units into %s IDR per USDC, rounded to the nearest rupiah, never dividing by zero', (fiat, usdc, expected) => {
    expect(effectiveIdrPerUsdc(fiat, usdc)).toBe(expected);
  });
});

describe('how often the settled screen asks the browser to look again', () => {
  it('keeps refreshing while the anchor still has work to do, and stops once the deposit is over', () => {
    expect(settledRefreshSecs('pending_anchor')).toBe(15);
    expect(settledRefreshSecs('pending_user')).toBe(15);
    expect(settledRefreshSecs('completed')).toBeUndefined();
    expect(settledRefreshSecs('refunded')).toBeUndefined();
    expect(settledRefreshSecs('expired')).toBeUndefined();
  });
});

describe('every screen wears the same small stylesheet', () => {
  it('lets a link wrap, so a 64-character Stellar transaction link cannot push the column wider than a phone', () => {
    const html = page('T', `<a href="https://stellar.expert/explorer/testnet/tx/${'ab'.repeat(32)}">${'ab'.repeat(32)}</a>`);
    expect(html).toContain('a{overflow-wrap:break-word;overflow-wrap:anywhere}');
  });

  it('wraps the body in a main column with the wordmark, a system font, no body margin, and unbreakable addresses that wrap', () => {
    const html = page('T', '<p>x</p>');
    expect(html).toContain('<style>');
    expect(html).toContain('max-width');
    expect(html).toContain('body{margin:0');
    expect(html).toContain('pre,code{white-space:pre-wrap;overflow-wrap:break-word;overflow-wrap:anywhere}');
    expect(html).toContain('input,select{width:100%;font:inherit;font-weight:400;');
    expect(html).toContain('<main><p class="brand">lolipay</p><h1>T</h1>');
    expect(html).toContain('<p>x</p></main>');
    expect(html).not.toContain('http-equiv');
  });
});

describe('the identity form says what to type', () => {
  it('labels the name fields and lets the browser autofill them', () => {
    expect(identityField('first_name')).toBe(
      '<label for="first_name">First name</label><input id="first_name" name="first_name" required maxlength="255" pattern=".*\\S.*" title="Fill in this box. Spaces alone do not count." autocomplete="given-name">',
    );
    expect(identityField('last_name')).toContain('Last name');
    expect(identityField('last_name')).toContain('autocomplete="family-name"');
  });

  it('refuses a blank-only name and a name longer than the server takes, in the browser and without a script', () => {
    for (const name of ['first_name', 'last_name']) {
      const html = identityField(name);
      expect(html).toContain('maxlength="255"');
      expect(html).toContain('pattern=".*\\S.*"');
      expect(html).toContain('title="Fill in this box. Spaces alone do not count."');
    }
    expect(identityField('email_address')).toContain('maxlength="255"');
    const blank = new RegExp('^(?:.*\\S.*)$', 'v');
    expect(blank.test('  ')).toBe(false);
    expect(blank.test('Sukarno')).toBe(true);
    expect(blank.test(' a ')).toBe(true);
  });

  it('tells a person with one name to write it in both boxes, under the last name', () => {
    const html = identityField('last_name');
    expect(html).toContain('<p class="hint" id="last_name_hint">If your document shows only one name, write it in both boxes.</p>');
    expect(html).toContain('aria-describedby="last_name_hint"');
    expect(identityField('first_name')).not.toContain('one name');
  });

  it('asks for the email as an email', () => {
    const html = identityField('email_address');
    expect(html).toContain('Email address');
    expect(html).toContain('type="email"');
    expect(html).toContain('autocomplete="email"');
  });

  it('offers the document types as a list with the Indonesian ID card first, and asks nothing the list already answers', () => {
    const html = identityField('id_type');
    expect(html).toContain('Identity document');
    expect(html).toContain('<select id="id_type" name="id_type">');
    expect(html).toContain('<option value="id_card" selected>KTP / national ID card</option>');
    expect(html).toContain('<option value="passport">Passport</option>');
    expect(html).toContain('<option value="drivers_license">Driving licence</option>');
    expect(html).not.toContain('required');
  });

  it('fills the issuing country with IDN and accepts only a three-letter code', () => {
    expect(identityField('id_country_code')).toBe(
      '<label for="id_country_code">Country that issued it (3-letter code)</label><input id="id_country_code" name="id_country_code" value="IDN" pattern="[A-Za-z]{3}" title="Use the 3-letter code, for example IDN for Indonesia." autocapitalize="characters" required aria-describedby="id_country_code_hint">' +
        '<p class="hint" id="id_country_code_hint">Keep IDN for Indonesia. For another country, use its 3-letter code, for example SGP for Singapore.</p>',
    );
  });

  it('the pattern means three letters and nothing else', () => {
    const three = new RegExp('^(?:[A-Za-z]{3})$', 'v');
    expect(three.test('IDN')).toBe(true);
    expect(three.test('Indonesia')).toBe(false);
    expect(three.test('ID')).toBe(false);
  });

  it('still renders a labelled required input for a field it has no words for, so a new required field is posted rather than lost', () => {
    const html = identityField('address');
    expect(html).toContain('name="address"');
    expect(html).toContain('<label for="address">address</label>');
    expect(identityField('address_line')).toContain('<label for="address_line">address line</label>');
    expect(html).toContain('required');
  });

  it('renders every required field with its name and a label', () => {
    expect(
      REQUIRED_KYC_FIELDS.every(
        (f) => identityField(f).includes(`name="${f}"`) && /<label[^>]*>[^<]+<\/label>/.test(identityField(f)),
      ),
    ).toBe(true);
  });
});
