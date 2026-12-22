import { Test } from '@nestjs/testing';
import { AdminController } from '../admin/admin.controller';
import { AdminService } from '../admin/admin.service';

const NOW_S = Math.floor(Date.now() / 1000);
const CLAIMED_AT = new Date('2026-12-22T10:00:00.000Z');

const ORDER = {
  id: 'order-1',
  tradeId: 'c'.repeat(64),
  contractId: 'CADMINTWIN',
  userAddress: 'GUSER',
  flow: 'TOP_UP',
  status: 'FUNDED',
  fiatCurrency: 'IDR',
  usdcAmount: BigInt('100000000'),
  fiatAmount: BigInt('1600000'),
  platformFeeBps: 30,
  lpFeeBps: 120,
  platformWallet: 'GPLATFORM',
  lpWallet: 'GLP',
  lpId: 'lp-1',
  lpPaymentDetails: 'BNI 9876543210 a/n Provider',
  lpPaymentLabel: 'ZZ-CLAIM-LABEL-7731',
  payDeadline: BigInt(NOW_S + 1800),
  confirmDeadline: BigInt(NOW_S + 3600),
  disputeDeadline: BigInt(NOW_S + 7200),
  createdAt: new Date(0),
  userClaimedPaidAt: null as Date | null,
};

async function adminListFor(role: 'admin' | 'resolver', rows: any[]) {
  const admin = {
    listOrders: jest.fn().mockResolvedValue(rows),
    config: jest.fn().mockResolvedValue({ postSettleDisputeWindowSecs: 3600 }),
    currentEscrowId: jest.fn().mockReturnValue('CCURRENT'),
  };
  const mod = await Test.createTestingModule({
    controllers: [AdminController],
    providers: [{ provide: AdminService, useValue: admin }],
  })
    .overrideGuard(require('@nestjs/passport').AuthGuard('jwt'))
    .useValue({ canActivate: () => true })
    .overrideGuard(require('../auth/roles.guard').RolesGuard)
    .useValue({ canActivate: () => true })
    .compile();
  const body = await mod.get(AdminController).listOrders({ user: { address: 'GADMIN', role } }, {} as any);
  return JSON.parse(JSON.stringify(body));
}

describe('the admin and resolver order list is identical whether or not the depositor claimed to have paid', () => {
  it.each(['admin', 'resolver'] as const)('C-2 twin: the %s list is deep-equal for a claimed and an unclaimed order and carries no claim key', async (role) => {
    const plain = await adminListFor(role, [{ ...ORDER }]);
    const claimed = await adminListFor(role, [{ ...ORDER, userClaimedPaidAt: CLAIMED_AT }]);
    expect(plain).toHaveLength(1);
    expect(claimed).toEqual(plain);
    expect(claimed[0]).not.toHaveProperty('user_claimed_paid_at');
  });
});
