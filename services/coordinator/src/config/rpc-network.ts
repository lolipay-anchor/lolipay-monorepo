import { Server } from '@stellar/stellar-sdk/rpc';
import { withRpcTimeout } from '../stellar/stellar-read.service';

export async function readRpcPassphrase(url: string, timeoutMs?: number): Promise<string | undefined> {
  try {
    const net = await withRpcTimeout(new Server(url).getNetwork(), 'getNetwork', timeoutMs);
    return typeof net?.passphrase === 'string' && net.passphrase !== '' ? net.passphrase : undefined;
  } catch {
    return undefined;
  }
}
