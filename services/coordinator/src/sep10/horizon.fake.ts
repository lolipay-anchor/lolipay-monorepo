import { Networks } from '@stellar/stellar-sdk';
import { AccountSignersService } from './account-signers.service';

export type FakeSigner = { key: string; weight: number; type: string };

export type FakeAccount = 'absent' | 'down' | { signers: FakeSigner[]; med: number };

export function fakeHorizon(account: FakeAccount) {
  global.fetch = jest.fn(async (url: any) => {
    const path = new URL(String(url)).pathname;
    if (path === '/') {
      return { status: 200, ok: true, json: async () => ({ network_passphrase: Networks.TESTNET }) } as any;
    }
    if (account === 'absent') return { status: 404, ok: false, json: async () => ({}) } as any;
    if (account === 'down') return { status: 500, ok: false, json: async () => ({}) } as any;
    return {
      status: 200,
      ok: true,
      json: async () => ({
        signers: account.signers,
        thresholds: { low_threshold: 0, med_threshold: account.med, high_threshold: 0 },
      }),
    } as any;
  }) as any;
}

export const ed25519 = (key: string, weight: number): FakeSigner => ({
  key,
  weight,
  type: 'ed25519_public_key',
});

export function unfundedSignerRead(): AccountSignersService {
  return Object.assign(Object.create(AccountSignersService.prototype), {
    load: async () => null,
  });
}
