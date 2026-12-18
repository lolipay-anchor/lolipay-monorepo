import { xdr, rpc } from '@stellar/stellar-sdk';
import fixture from './fixtures/latest-ledger-protocol-30.json';
import { StellarReadService } from './stellar-read.service';

describe('protocol 30 ledger header', () => {
  it('fixture is a protocol 30 ledger', () => {
    expect(fixture.protocolVersion).toBe(30);
  });

  it('decodes the real protocol 30 header the RPC returned', () => {
    const header = xdr.LedgerHeader.fromXDR(fixture.headerXdr, 'base64');
    expect(header.ledgerSeq).toBe(fixture.sequence);
  });

  it('latestLedgerCloseTime reads the close time through the SDK getLatestLedger parser', async () => {
    const realFetch = global.fetch;
    global.fetch = jest.fn(async () =>
      new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: fixture }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    ) as unknown as typeof fetch;
    try {
      const svc = Object.create(StellarReadService.prototype) as StellarReadService;
      (svc as any).createRpcServer = () => new rpc.Server('http://rpc.invalid', { allowHttp: true });
      const at = await svc.latestLedgerCloseTime();
      expect(at.getTime()).toBe(Number(fixture.closeTime) * 1000);
    } finally {
      global.fetch = realFetch;
    }
  });
});
