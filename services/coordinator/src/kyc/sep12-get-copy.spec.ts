import { Sep12Service, IDENTITY_TRY_AGAIN_SENTENCE } from './sep12.service';
import { IDENTITY_REFUSED_SENTENCE } from '../sep24/interactive-sentence';
import { DiditRefusalsService } from '../monitoring/didit-refusals.service';

const REF = 'GA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJVSGZ';

function svc(opts: { row?: any; refusedAnywhere?: any }) {
  const prisma: any = {
    kycVerification: {
      findUnique: jest.fn(async () => opts.row ?? null),
      findFirst: jest.fn(async () => opts.refusedAnywhere ?? null),
    },
  };
  const people = { lookupPerson: jest.fn(async () => ({ id: 'person-1' })) } as any;
  const cfg = { diditEnvironment: 'sandbox', kycRequireAml: true } as any;
  return new Sep12Service(prisma, people, {} as any, cfg, new DiditRefusalsService());
}

const REASONS = ['sanctions or watchlist match', 'the refusal carried no readable cause', 'the operator marked this identity as refused'];

describe('what a person reads when an identity check ends', () => {
  it.each(REASONS)('says one fixed sentence for a refusal, never the stored reason %s', async (reason) => {
    const row = { customerRef: REF, personId: 'person-1', status: 'REJECTED', rejectionReason: reason };
    const res: any = await svc({ row }).get(REF);
    expect(res.status).toBe('REJECTED');
    expect(res.message).toBe(IDENTITY_REFUSED_SENTENCE);
  });

  it('says the same sentence for a refusal found through the person when this wallet has no row', async () => {
    const refusedAnywhere = { customerRef: 'other', status: 'REJECTED', rejectionReason: 'sanctions or watchlist match' };
    const res: any = await svc({ refusedAnywhere }).get(REF);
    expect(res.message).toBe(IDENTITY_REFUSED_SENTENCE);
  });

  it('says the same sentence for a refusal held under another wallet of the same person', async () => {
    const row = { customerRef: REF, personId: 'person-1', status: 'NEEDS_INFO', deliveredAt: null };
    const refusedAnywhere = { status: 'REJECTED', rejectionReason: 'sanctions or watchlist match' };
    const res: any = await svc({ row, refusedAnywhere }).get(REF);
    expect(res.status).toBe('REJECTED');
    expect(res.message).toBe(IDENTITY_REFUSED_SENTENCE);
  });

  it('says one sentence for a check that does not count, whatever the cause', async () => {
    const row = { customerRef: REF, personId: 'person-1', status: 'NEEDS_INFO', deliveredAt: new Date(), rejectionReason: 'the required screening could not be carried out' };
    const res: any = await svc({ row }).get(REF);
    expect(res.status).toBe('NEEDS_INFO');
    expect(res.message).toBe(IDENTITY_TRY_AGAIN_SENTENCE);
    expect(res.message).toBe(
      'Your last identity check does not count at the moment. Send your details again to start a new one. ' +
        'Enter your name the way it is on the document. Do the face check in good light, with nothing covering your face.',
    );
    expect(JSON.stringify(res)).not.toContain('screening');
  });

  it('says nothing for a row no delivery has touched', async () => {
    const row = { customerRef: REF, personId: 'person-1', status: 'NEEDS_INFO', deliveredAt: null };
    const res: any = await svc({ row }).get(REF);
    expect(res).not.toHaveProperty('message');
  });
});
