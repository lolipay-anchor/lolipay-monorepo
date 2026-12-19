import { ForbiddenException, ServiceUnavailableException } from '@nestjs/common';
import { assertLiveResolver, assertResolverMayRead } from './resolver-scope';

const RESOLVER = 'GRESOLVER';
const OTHER = 'GOTHER';

function chain(answer: string | Error) {
  return { readEscrowResolver: jest.fn(async () => { if (answer instanceof Error) throw answer; return answer; }) } as any;
}

describe('assertLiveResolver', () => {
  it('admits the address the contract names, asking the contract it was given', async () => {
    const stellar = chain(RESOLVER);
    await expect(assertLiveResolver(stellar, 'CESCROW', RESOLVER)).resolves.toBeUndefined();
    expect(stellar.readEscrowResolver).toHaveBeenCalledWith('CESCROW');
  });

  it('refuses any other address with 403', async () => {
    await expect(assertLiveResolver(chain(OTHER), 'CESCROW', RESOLVER)).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('refuses with 503, not a pass, when the chain cannot be read', async () => {
    await expect(assertLiveResolver(chain(new Error('rpc down')), 'CESCROW', RESOLVER)).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
  });
});

describe('assertResolverMayRead', () => {
  it('refuses an undisputed order with 403 before asking the chain anything', async () => {
    const stellar = chain(RESOLVER);
    await expect(assertResolverMayRead(stellar, { disputeAt: null }, 'CESCROW', RESOLVER)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(stellar.readEscrowResolver).not.toHaveBeenCalled();
  });

  it('admits a disputed order for the live resolver and refuses it for anyone else', async () => {
    const order = { disputeAt: new Date() };
    await expect(assertResolverMayRead(chain(RESOLVER), order, 'CESCROW', RESOLVER)).resolves.toBeUndefined();
    await expect(assertResolverMayRead(chain(OTHER), order, 'COLD', RESOLVER)).rejects.toBeInstanceOf(ForbiddenException);
  });
});
