import { ForbiddenException, ServiceUnavailableException } from '@nestjs/common';
import { StellarReadService } from '../stellar/stellar-read.service';

type Reader = Pick<StellarReadService, 'readEscrowResolver'>;

export async function assertLiveResolver(stellar: Reader, contractId: string, caller: string): Promise<void> {
  let live: string;
  try {
    live = await stellar.readEscrowResolver(contractId);
  } catch (err) {
    console.error('readEscrowResolver error:', err instanceof Error ? err.message : String(err));
    throw new ServiceUnavailableException(
      'cannot read who the resolver is right now — refusing rather than guessing',
    );
  }
  if (live !== caller) {
    throw new ForbiddenException('this login is not the resolver the contract names');
  }
}

export async function assertResolverMayRead(
  stellar: Reader,
  order: { disputeAt?: Date | null },
  contractId: string,
  caller: string,
): Promise<void> {
  if (!order.disputeAt) {
    throw new ForbiddenException('the resolver sees an order only once a dispute on it has been seen on chain');
  }
  await assertLiveResolver(stellar, contractId, caller);
}
