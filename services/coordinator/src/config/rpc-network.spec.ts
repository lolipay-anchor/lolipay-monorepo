import { readRpcPassphrase } from './rpc-network';

const mockGetNetwork = jest.fn();
jest.mock('@stellar/stellar-sdk/rpc', () => ({
  Server: jest.fn().mockImplementation(() => ({ getNetwork: mockGetNetwork })),
}));

describe('asking the endpoint which network it serves', () => {
  beforeEach(() => mockGetNetwork.mockReset());

  it('returns the passphrase it reports', async () => {
    mockGetNetwork.mockResolvedValue({ passphrase: 'Test SDF Network ; September 2015' });
    await expect(readRpcPassphrase('https://rpc.example.test')).resolves.toBe('Test SDF Network ; September 2015');
  });

  it.each([
    ['a refusal', () => Promise.reject(new Error('down'))],
    ['an answer without a passphrase', () => Promise.resolve({})],
    ['a passphrase that is not text', () => Promise.resolve({ passphrase: 7 })],
    ['no answer inside the timeout', () => new Promise(() => undefined)],
  ])('returns undefined for %s, never throws', async (_n, answer) => {
    mockGetNetwork.mockImplementation(answer);
    await expect(readRpcPassphrase('https://rpc.example.test', 20)).resolves.toBeUndefined();
  });
});
