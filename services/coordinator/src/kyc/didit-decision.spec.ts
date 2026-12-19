import { HIT_REFUSAL, SCREENING_DID_NOT_RUN, SCREENING_REQUIRED_FAILED, UNREADABLE_DECLINE, UNREADABLE_SCREENING } from './screening-requirement';
import { readDiditDecision } from './didit-decision';

const clean = { status: 'Approved', total_hits: 0, hits: [], warnings: [] };
const hit = { status: 'Declined', total_hits: 2, hits: [{ sanction_matches: [{}] }], warnings: [] };
const belowThreshold = { status: 'Approved', total_hits: 3, hits: [{}], warnings: [] };
const inReview = { status: 'In Review', total_hits: 1, hits: [{}], warnings: [] };
const unperformed = { status: 'Declined', total_hits: 0, hits: [], warnings: ['COULD_NOT_PERFORM_AML_SCREENING'] };

const payload = (over: Record<string, unknown> = {}) => ({
  status: 'Approved',
  session_id: 'sess-1',
  vendor_data: 'GABC',
  environment: 'sandbox',
  decision: { aml_screenings: [clean] },
  ...over,
});

describe('what the anchor concludes from a delivery', () => {
  it('accepts an approved customer whose screening ran and found nothing', () => {
    expect(readDiditDecision(payload())).toEqual({
      status: 'ACCEPTED',
      screened: true,
      environment: 'sandbox',
      providerRef: 'sess-1',
      customerRef: 'GABC',
    });
  });

  it('does not call a customer screened when the workflow carried no screening at all', () => {
    const res = readDiditDecision(payload({ decision: { aml_screenings: [] } }));
    expect(res.status).toBe('ACCEPTED');
    expect(res.screened).toBe(false);
  });

  it('does not call a customer screened when the decision has no screening key', () => {
    expect(readDiditDecision(payload({ decision: {} })).screened).toBe(false);
  });

  it('does not call a customer screened when the screening could not be performed', () => {
    const res = readDiditDecision(payload({ decision: { aml_screenings: [unperformed] } }));
    expect(res.screened).toBe(false);
    expect(res.status).toBe('NEEDS_INFO');
  });

  it('does not call a customer screened when any one of several screenings found a hit', () => {
    const res = readDiditDecision(payload({ decision: { aml_screenings: [clean, hit] } }));
    expect(res.screened).toBe(false);
    expect(res.status).toBe('REJECTED');
  });

  it('refuses a customer whose screening carried hits however the vendor weighed them, under either flag, because an approval the anchor cannot call clean must never become a delivered acceptance that AML-optional would let move funds', () => {
    for (const requireAml of [true, false]) {
      const res = readDiditDecision(payload({ decision: { aml_screenings: [belowThreshold] } }), requireAml);
      expect(res.status).toBe('REJECTED');
      expect(res.rejectionReason).toBe('sanctions or watchlist match');
      expect(res.screened).toBe(false);
    }
  });

  it('opens nothing on an approval whose screening shape it cannot read: an unknown warning, a missing total or an empty entry asks the customer again, never a sanctions match and never a delivered acceptance', () => {
    const unfamiliar = [
      { status: 'Approved', total_hits: 0, hits: [], warnings: ['SOME_NEW_BENIGN_WARNING'] },
      { status: 'Approved', total_hits: 0, hits: [], warnings: 'SOME_NEW_BENIGN_WARNING' },
      { status: 'Approved', hits: [] },
      { status: 'Approved', total_hits: '0', hits: [] },
      {},
    ];
    for (const entry of unfamiliar) {
      for (const requireAml of [true, false]) {
        const res = readDiditDecision(payload({ decision: { aml_screenings: [entry] } }), requireAml);
        expect(res.status).toBe('NEEDS_INFO');
        expect(res.screened).toBe(false);
        expect(res.rejectionReason).toBe(UNREADABLE_SCREENING);
      }
    }
  });

  it.each([
    ['an entry with nothing in it at all', {}],
    ['a hit count that is not a number', { status: 'Approved', total_hits: '0', hits: [], warnings: [] }],
    ['a hit count that is absent', { status: 'Approved', hits: [], warnings: [] }],
    ['warnings in a shape the anchor cannot read', { status: 'Approved', total_hits: 0, hits: [], warnings: 'none' }],
    ['warnings carrying anything at all', { status: 'Approved', total_hits: 0, hits: [], warnings: [{ code: 'X' }] }],
    ['hits present despite a zero count', { status: 'Approved', total_hits: 0, hits: [{}], warnings: [] }],
  ])('refuses to read %s as a clean screening', (_n, entry) => {
    const res = readDiditDecision(payload({ decision: { aml_screenings: [entry] } }));
    expect(res.screened).toBe(false);
    expect(res.status).not.toBe('ACCEPTED');
  });

  it('does not call a customer screened while a screening is still under review', () => {
    expect(readDiditDecision(payload({ decision: { aml_screenings: [inReview] } })).screened).toBe(false);
  });

  it('does not treat an unrecognised screening verdict as cleared', () => {
    const odd = { status: 'Something', total_hits: 0, hits: [], warnings: [] };
    expect(readDiditDecision(payload({ decision: { aml_screenings: [odd] } })).screened).toBe(false);
  });

  it('does not let a document problem rescue a screening the anchor could not read as clean', () => {
    const res = readDiditDecision(
      payload({ status: 'Declined', decision: { aml_screenings: [belowThreshold], id_verifications: [{ status: 'Expired' }] } }),
    );
    expect(res.status).toBe('REJECTED');
  });

  it.each([['Expired'], ['Not Finished'], ['In Review']])(
    'lets a customer try again when the document outcome was %s rather than a refusal',
    (docStatus) => {
      const res = readDiditDecision(
        payload({ status: 'Declined', decision: { aml_screenings: [clean], id_verifications: [{ status: docStatus }] } }),
      );
      expect(res.status).toBe('NEEDS_INFO');
    },
  );

  it.each([
    ['a screening still under review while the document also failed', inReview, 'Declined'],
    ['a screening the vendor approved over hits, while the document failed', belowThreshold, 'Declined'],
    ['a screening still under review and a document merely expired', inReview, 'Expired'],
  ])('lets an adverse finding dominate: %s', (_n, screening, docStatus) => {
    const res = readDiditDecision(
      payload({ status: 'Declined', decision: { aml_screenings: [screening], id_verifications: [{ status: docStatus }] } }),
    );
    expect(res.status).toBe('REJECTED');
  });

  it('does not tell a customer they matched a watchlist when the screening merely could not run', () => {
    const unperformedEntry = { status: 'Declined', total_hits: 0, hits: [], warnings: ['COULD_NOT_PERFORM_AML_SCREENING'] };
    const res = readDiditDecision(payload({ status: 'Declined', decision: { aml_screenings: [unperformedEntry] } }));
    expect(res.status).toBe('REJECTED');
    expect(res.rejectionReason).not.toContain('watchlist');
  });

  it('refuses an identity the screening found on a list', () => {
    const res = readDiditDecision(payload({ status: 'Declined', decision: { aml_screenings: [hit] } }));
    expect(res.status).toBe('REJECTED');
    expect(res.screened).toBe(false);
  });

  it('lets a customer try again when only the document failed', () => {
    const res = readDiditDecision(
      payload({ status: 'Declined', decision: { aml_screenings: [clean], id_verifications: [{ status: 'Declined' }] } }),
    );
    expect(res.status).toBe('NEEDS_INFO');
  });

  it('refuses rather than invites a retry when a refusal cannot be explained', () => {
    expect(readDiditDecision(payload({ status: 'Declined', decision: {} })).status).toBe('REJECTED');
  });

  it.each([
    ['In Review', 'PROCESSING'],
    ['Not Started', 'PROCESSING'],
    ['In Progress', 'PROCESSING'],
    ['Awaiting User', 'NEEDS_INFO'],
    ['Resubmitted', 'NEEDS_INFO'],
    ['Abandoned', 'NEEDS_INFO'],
    ['Expired', 'NEEDS_INFO'],
    ['Kyc Expired', 'NEEDS_INFO'],
  ])('maps %s to %s', (status, expected) => {
    expect(readDiditDecision(payload({ status })).status).toBe(expected);
  });

  it.each(['approved', 'APPROVED', 'Somethingelse', ''])(
    'refuses to guess at the unrecognised status %s, and says it did not understand',
    (status) => {
      const res = readDiditDecision(payload({ status }));
      expect(res.status).toBe('PROCESSING');
      expect(res.unrecognisedStatus).toBe(status);
    },
  );

  it('carries the environment through, because a mocked approval must never look real', () => {
    expect(readDiditDecision(payload({ environment: 'live' })).environment).toBe('live');
    expect(readDiditDecision(payload({ environment: undefined })).environment).toBeUndefined();
  });

  it('never reports a customer reference the delivery did not carry', () => {
    expect(readDiditDecision(payload({ vendor_data: undefined })).customerRef).toBeUndefined();
  });
});

describe('the customer reference arrives with the signature this anchor put beside it', () => {
  const REF = 'GA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJVSGZ';
  const TAG = 'a'.repeat(64);

  it('splits the reference from the signature', () => {
    const res = readDiditDecision(payload({ vendor_data: `${REF}.${TAG}` }));
    expect(res.customerRef).toBe(REF);
    expect(res.customerTag).toBe(TAG);
  });

  it('keeps a memo in the reference', () => {
    const res = readDiditDecision(payload({ vendor_data: `${REF}:12345.${TAG}` }));
    expect(res.customerRef).toBe(`${REF}:12345`);
    expect(res.customerTag).toBe(TAG);
  });

  it.each([
    ['an unsigned reference', REF],
    ['a suffix that is too short', `${REF}.${'a'.repeat(63)}`],
    ['a suffix with upper-case hex', `${REF}.${'A'.repeat(64)}`],
    ['a suffix that is longer', `${REF}.${'a'.repeat(65)}`],
  ])('returns %s unchanged and unsigned', (_n, vendor) => {
    const res = readDiditDecision(payload({ vendor_data: vendor }));
    expect(res.customerRef).toBe(vendor);
    expect(res.customerTag).toBeUndefined();
  });

  it('does not invent a signature for a reference that is not a string', () => {
    const res = readDiditDecision(payload({ vendor_data: { not: 'a string' } }));
    expect(res.customerTag).toBeUndefined();
  });
});

describe('a refusal names the worst thing that happened, not the first one checked', () => {
  it('names the hit, not the gap, when one screening matched and another could not run', () => {
    const res = readDiditDecision(
      payload({ status: 'Declined', decision: { aml_screenings: [hit, unperformed] } }),
    );
    expect(res.status).toBe('REJECTED');
    expect(res.rejectionReason).toBe('sanctions or watchlist match');
  });

  it('says the screening could not run when that is the only thing wrong', () => {
    const res = readDiditDecision(
      payload({ status: 'Declined', decision: { aml_screenings: [unperformed] } }),
    );
    expect(res.status).toBe('REJECTED');
    expect(res.rejectionReason).toBe('the required screening could not be carried out');
  });

  it('invites a retry rather than banning a customer whose document failed, even though no screening could run without it', () => {
    const res = readDiditDecision(
      payload({
        status: 'Declined',
        decision: { aml_screenings: [unperformed], id_verifications: [{ status: 'Declined' }] },
      }),
    );
    expect(res.status).toBe('NEEDS_INFO');
  });

  it('still bans a document failure that arrives beside a real match', () => {
    const res = readDiditDecision(
      payload({
        status: 'Declined',
        decision: { aml_screenings: [hit], id_verifications: [{ status: 'Declined' }] },
      }),
    );
    expect(res.status).toBe('REJECTED');
    expect(res.rejectionReason).toBe('sanctions or watchlist match');
  });
});

describe('a warning never outranks a hit that is sitting right beside it', () => {
  const matchedButLabelledUnscreenable = {
    status: 'Declined',
    total_hits: 5,
    hits: [{ sanction_matches: [{ name: 'OFAC' }] }],
    warnings: ['COULD_NOT_PERFORM_AML_SCREENING'],
  };

  it('refuses a screening that carried matches, however it labelled itself', () => {
    const res = readDiditDecision(
      payload({
        status: 'Declined',
        decision: { aml_screenings: [matchedButLabelledUnscreenable] },
      }),
    );
    expect(res.status).toBe('REJECTED');
    expect(res.rejectionReason).toBe('sanctions or watchlist match');
  });

  it('refuses it even when a failed document offers an easier way out', () => {
    const res = readDiditDecision(
      payload({
        status: 'Declined',
        decision: {
          aml_screenings: [matchedButLabelledUnscreenable],
          id_verifications: [{ status: 'Declined' }],
        },
      }),
    );
    expect(res.status).toBe('REJECTED');
    expect(res.rejectionReason).toBe('sanctions or watchlist match');
  });

  it('still lets a genuinely empty unperformed screening invite a retry beside a failed document', () => {
    const res = readDiditDecision(
      payload({
        status: 'Declined',
        decision: {
          aml_screenings: [unperformed],
          id_verifications: [{ status: 'Declined' }],
        },
      }),
    );
    expect(res.status).toBe('NEEDS_INFO');
  });

  it('a screening the provider could not perform refuses for good only while AML is required; when it is optional the customer is asked again', () => {
    const declined = payload({ status: 'Declined', decision: { aml_screenings: [unperformed], id_verifications: [{ status: 'Approved' }] } });
    expect(readDiditDecision(declined, true).status).toBe('REJECTED');
    expect(readDiditDecision(declined, false).status).toBe('NEEDS_INFO');
  });

  it('marks only the unreadable approval, so an abandoned session, an expired one or a blurry document is not counted as a delivery this anchor could not read', () => {
    const ordinary = [
      payload({ status: 'Abandoned' }),
      payload({ status: 'Expired' }),
      payload({ status: 'Kyc Expired' }),
      payload({ status: 'Awaiting User' }),
      payload({ status: 'Resubmitted' }),
      payload({ status: 'Declined', decision: { aml_screenings: [], id_verifications: [{ status: 'Expired' }] } }),
    ];
    for (const p of ordinary) {
      const res = readDiditDecision(p, false);
      expect(res.status).toBe('NEEDS_INFO');
      expect(res.rejectionReason).toBeUndefined();
    }
  });

  it('marks a screening the vendor could not run with its own marker on an approval under both flags, and on a decline when AML is optional, so an outage at the vendor is counted apart from an unreadable payload', () => {
    const approved = payload({ decision: { aml_screenings: [unperformed] } });
    for (const requireAml of [true, false]) {
      const res = readDiditDecision(approved, requireAml);
      expect(res.status).toBe('NEEDS_INFO');
      expect(res.rejectionReason).toBe(SCREENING_DID_NOT_RUN);
      expect(res.screened).toBe(false);
    }
    const declined = payload({ status: 'Declined', decision: { aml_screenings: [unperformed], id_verifications: [{ status: 'Approved' }] } });
    expect(readDiditDecision(declined, false).rejectionReason).toBe(SCREENING_DID_NOT_RUN);
    expect(readDiditDecision(declined, true).rejectionReason).toBe('the required screening could not be carried out');
  });

  it('files a delivery that carries both a not-performed entry and an unreadable one as unreadable, not as a vendor outage, because the drift alert must see it', () => {
    const mixed = [unperformed, { status: 'Approved', total_hits: '0', hits: [] }];
    for (const requireAml of [true, false]) {
      const res = readDiditDecision(payload({ decision: { aml_screenings: mixed } }), requireAml);
      expect(res.status).toBe('NEEDS_INFO');
      expect(res.rejectionReason).toBe(UNREADABLE_SCREENING);
    }
  });

  it('still refuses a screening that could not run when the same delivery also carries a hit, because a hit outranks every other reading', () => {
    const both = { status: 'Approved', total_hits: 1, hits: [{}], warnings: ['COULD_NOT_PERFORM_AML_SCREENING'] };
    for (const requireAml of [true, false]) {
      const res = readDiditDecision(payload({ decision: { aml_screenings: [both] } }), requireAml);
      expect(res.status).toBe('REJECTED');
      expect(res.rejectionReason).toBe(HIT_REFUSAL);
    }
  });


  it('asks a declined customer again when the screening it carries cannot be read and shows no hit, with the unreadable marker so the drift alert sees it, instead of banning them for good on a payload shape', () => {
    const odd = [
      { status: 'Something', total_hits: 0, hits: [], warnings: [] },
      {},
      { status: 'Approved', total_hits: '0', hits: [] },
      { status: 'Approved', total_hits: 0, hits: [], warnings: ['NEW_WARNING'] },
      { status: 'Approved', total_hits: 0, hits: [], warnings: 'SOME_NEW_WARNING' },
    ];
    for (const entry of odd) {
      for (const requireAml of [true, false]) {
        const res = readDiditDecision(payload({ status: 'Declined', decision: { aml_screenings: [entry] } }), requireAml);
        expect(res.status).toBe('NEEDS_INFO');
        expect(res.rejectionReason).toBe(UNREADABLE_SCREENING);
      }
    }
    const withHit = readDiditDecision(payload({ status: 'Declined', decision: { aml_screenings: [hit] } }));
    expect(withHit.status).toBe('REJECTED');
    expect(withHit.rejectionReason).toBe(HIT_REFUSAL);
  });

  it('reads a not-performed warning written as a string the same way on a decline as on an approval, so the shape of one field cannot turn a retry into a lifetime refusal', () => {
    const stringy = { status: 'Declined', total_hits: 0, hits: [], warnings: 'COULD_NOT_PERFORM_AML_SCREENING' };
    const declined = payload({ status: 'Declined', decision: { aml_screenings: [stringy], id_verifications: [{ status: 'Approved' }] } });
    expect(readDiditDecision(declined, false)).toMatchObject({ status: 'NEEDS_INFO', rejectionReason: SCREENING_DID_NOT_RUN });
    expect(readDiditDecision(declined, true)).toMatchObject({ status: 'REJECTED', rejectionReason: SCREENING_REQUIRED_FAILED });
    for (const requireAml of [true, false]) {
      expect(readDiditDecision(payload({ decision: { aml_screenings: [stringy] } }), requireAml)).toMatchObject({ status: 'NEEDS_INFO', rejectionReason: SCREENING_DID_NOT_RUN });
    }
  });

  it('does not call a decline whose screening is clean a vendor outage, because the did-not-run marker needs at least one entry that did not run', () => {
    const declined = payload({ status: 'Declined', decision: { aml_screenings: [clean], id_verifications: [{ status: 'Approved' }] } });
    for (const requireAml of [true, false]) {
      const res = readDiditDecision(declined, requireAml);
      expect(res.status).toBe('REJECTED');
      expect(res.rejectionReason).toBe(UNREADABLE_DECLINE);
    }
  });
});

describe('a session the vendor has only created is not a vendor that has spoken', () => {
  it('marks Not Started so the anchor can keep the door to the vendor open', () => {
    expect(readDiditDecision(payload({ status: 'Not Started' }))).toMatchObject({ status: 'PROCESSING', notStarted: true });
  });

  it.each(['In Progress', 'In Review'])('does not mark %s, which means the person is inside or past the session', (status) => {
    expect(readDiditDecision(payload({ status }))).not.toHaveProperty('notStarted');
  });
});

describe('a decline the person could correct by trying again', () => {
  const passedDocument = { status: 'Approved', warnings: [] };
  const warn = (risk: string) => ({ feature: 'X', risk, log_type: 'error' });
  const declined = (over: Record<string, unknown>) =>
    readDiditDecision(
      payload({
        status: 'Declined',
        decision: { aml_screenings: [clean], id_verifications: [passedDocument], ...over },
      }),
    );
  const liveness = (...risks: string[]) => ({
    liveness_checks: [{ status: 'Declined', warnings: risks.map(warn) }],
  });
  const faceMatch = (...risks: string[]) => ({
    face_matches: [{ status: 'Declined', warnings: risks.map(warn) }],
  });

  it.each([
    'NO_FACE_DETECTED',
    'LOW_LIVENESS_SCORE',
    'MULTIPLE_FACES_DETECTED',
    'LOW_FACE_QUALITY',
    'LOW_FACE_LUMINANCE',
    'HIGH_FACE_LUMINANCE',
    'HIGH_FACE_OCCLUSION',
  ])('lets the person try again after a failed liveness check named %s', (risk) => {
    const res = declined(liveness(risk));
    expect(res.status).toBe('NEEDS_INFO');
    expect(res.rejectionReason).toBeUndefined();
  });

  it.each(['LOW_FACE_MATCH_SIMILARITY', 'NO_FACE_IN_SELFIE'])(
    'lets the person try again after a failed face match named %s',
    (risk) => {
      expect(declined(faceMatch(risk)).status).toBe('NEEDS_INFO');
    },
  );

  it('lets the person try again when a name that did not match the document comes with a failed face match', () => {
    const res = declined({
      ...faceMatch('LOW_FACE_MATCH_SIMILARITY'),
      id_verifications: [{ status: 'Approved', warnings: [warn('FULL_NAME_MISMATCH_WITH_PROVIDED')] }],
    });
    expect(res.status).toBe('NEEDS_INFO');
  });

  it.each([
    'LIVENESS_FACE_ATTACK',
    'FACE_IN_BLOCKLIST',
    'POSSIBLE_FACE_IN_BLOCKLIST',
    'DUPLICATED_FACE',
    'POSSIBLE_DUPLICATED_FACE',
    'NO_REFERENCE_IMAGE',
    'FACE_MATCH_NOT_COMPUTED',
    'SOMETHING_DIDIT_ADDS_NEXT_YEAR',
  ])('keeps the refusal when the failed check names %s', (risk) => {
    const res = declined(liveness(risk));
    expect(res.status).toBe('REJECTED');
    expect(res.rejectionReason).toBe(UNREADABLE_DECLINE);
  });

  it('keeps the refusal when a correctable cause comes with a fraud warning on another check', () => {
    const res = declined({ ...liveness('LOW_LIVENESS_SCORE'), ...faceMatch('LIVENESS_FACE_ATTACK') });
    expect(res.status).toBe('REJECTED');
  });

  it('keeps the refusal when a correctable cause comes with a warning on the document or the network', () => {
    const doc = declined({
      ...liveness('LOW_LIVENESS_SCORE'),
      id_verifications: [{ status: 'Approved', warnings: [warn('ID_DOCUMENT_IN_BLOCKLIST')] }],
    });
    const net = declined({ ...liveness('LOW_LIVENESS_SCORE'), ip_analyses: [{ warnings: [warn('VPN_OR_TOR_DETECTED')] }] });
    expect(doc.status).toBe('REJECTED');
    expect(net.status).toBe('REJECTED');
  });

  it('keeps the refusal when a warning has no readable risk', () => {
    const res = declined({ liveness_checks: [{ status: 'Declined', warnings: [{ risk: 7 }, 'LOW_LIVENESS_SCORE'] }] });
    expect(res.status).toBe('REJECTED');
  });

  it('keeps the refusal when no check failed and nothing is named', () => {
    expect(declined({}).status).toBe('REJECTED');
    expect(declined({ liveness_checks: [{ status: 'Declined', warnings: [] }] }).status).toBe('REJECTED');
  });

  it('keeps the refusal when the warning sits on a check that passed', () => {
    const res = declined({ liveness_checks: [{ status: 'Approved', warnings: [warn('LOW_LIVENESS_SCORE')] }] });
    expect(res.status).toBe('REJECTED');
  });

  it('keeps the refusal when the document is not shown as approved', () => {
    expect(declined({ ...liveness('LOW_LIVENESS_SCORE'), id_verifications: undefined }).status).toBe('REJECTED');
    expect(declined({ ...liveness('LOW_LIVENESS_SCORE'), id_verifications: [] }).status).toBe('REJECTED');
  });

  it('keeps the refusal when a sanctions hit comes with a correctable cause', () => {
    const res = declined({ ...liveness('LOW_LIVENESS_SCORE'), aml_screenings: [hit] });
    expect(res.status).toBe('REJECTED');
    expect(res.rejectionReason).toBe(HIT_REFUSAL);
  });

  it('keeps the screening refusal when the screening could not run and a correctable cause comes with it', () => {
    const res = declined({ ...liveness('LOW_LIVENESS_SCORE'), aml_screenings: [unperformed] });
    expect(res.rejectionReason).toBe(SCREENING_REQUIRED_FAILED);
  });

  it('refuses when a warning sits too deep in the payload to be read', () => {
    let deep: any = { warnings: [{ risk: 'LOW_LIVENESS_SCORE' }] };
    for (let i = 0; i < 12; i++) deep = { x: deep };
    const res = declined({ ...liveness('LOW_LIVENESS_SCORE'), deep });
    expect(res.status).toBe('REJECTED');
  });

  it('does not let a stranger status through as a decline cause', () => {
    const res = declined({ liveness_checks: [{ status: 'In Review', warnings: [warn('LOW_LIVENESS_SCORE')] }] });
    expect(res.status).toBe('REJECTED');
  });

  it('lets the person try again when the document itself was declined for a name that did not match', () => {
    const res = declined({
      id_verifications: [{ status: 'Declined', warnings: [warn('FULL_NAME_MISMATCH_WITH_PROVIDED')] }],
    });
    expect(res.status).toBe('NEEDS_INFO');
  });
});
