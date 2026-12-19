import { Server } from '@stellar/stellar-sdk/rpc';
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
    ['an empty passphrase', () => Promise.resolve({ passphrase: '' })],
    ['no answer inside the timeout', () => new Promise(() => undefined)],
  ])('returns undefined for %s, never throws', async (_n, answer) => {
    mockGetNetwork.mockImplementation(answer);
    await expect(readRpcPassphrase('https://rpc.example.test', 20)).resolves.toBeUndefined();
  });

  it('builds the client from the url it was given', async () => {
    mockGetNetwork.mockResolvedValue({ passphrase: 'x' });
    await readRpcPassphrase('https://rpc.example.test');
    expect(Server).toHaveBeenLastCalledWith('https://rpc.example.test');
  });

  it('gives up after the default five seconds, no sooner and no later', async () => {
    jest.useFakeTimers();
    try {
      mockGetNetwork.mockImplementation(() => new Promise(() => undefined));
      let settled = false;
      const p = readRpcPassphrase('https://rpc.example.test').then((v) => { settled = true; return v; });
      await jest.advanceTimersByTimeAsync(4900);
      expect(settled).toBe(false);
      await jest.advanceTimersByTimeAsync(200);
      expect(settled).toBe(true);
      await expect(p).resolves.toBeUndefined();
    } finally {
      jest.useRealTimers();
    }
  });
});
