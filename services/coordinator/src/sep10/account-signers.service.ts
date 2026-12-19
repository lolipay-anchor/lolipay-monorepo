import { ForbiddenException, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { MuxedAccount } from '@stellar/stellar-sdk';
import { AppConfigService } from '../config/app-config.service';

export const HORIZON_TIMEOUT_MS = 8000;

export const KEY_CANNOT_SIGN_ALONE =
  "On the Stellar network, your wallet's key cannot send funds from this account on its own, so lolipay did not accept its signature and this attempt recorded nothing. lolipay can accept it only once the account's signing settings let that key send funds on its own.";

export const ACCOUNT_NOT_READABLE =
  'lolipay could not check this account on the Stellar network, so this attempt did not go through and recorded nothing. Try again in a moment.';

export interface AccountSigner {
  key: string;
  weight: number;
  type: string;
}

export interface AccountSigners {
  signers: AccountSigner[];
  medThreshold: number;
}

export function baseStellarAccount(address: string): string {
  if (!address.startsWith('M')) return address;
  return MuxedAccount.fromAddress(address, '0').baseAccount().accountId();
}

export function accountOf(subject: string): string {
  return baseStellarAccount(subject.split(':')[0]);
}

@Injectable()
export class AccountSignersService {
  private networkChecked = false;

  constructor(private cfg: AppConfigService) {}

  async load(address: string): Promise<AccountSigners | null> {
    await this.assertSameNetwork();
    const account = baseStellarAccount(address);
    const res = await this.get(`/accounts/${encodeURIComponent(account)}`);
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`horizon answered ${res.status} for ${account}`);

    const body = (await res.json()) as {
      signers?: AccountSigner[];
      thresholds?: { med_threshold?: number };
    };
    const medThreshold = body.thresholds?.med_threshold;
    if (!Number.isInteger(medThreshold)) {
      throw new Error(`horizon returned no medium threshold for ${account}`);
    }
    const signers = (body.signers ?? []).filter((s) => s.weight > 0);
    return { signers, medThreshold: medThreshold as number };
  }

  async assertControlsAccount(address: string): Promise<void> {
    let account: AccountSigners | null;
    try {
      account = await this.load(address);
    } catch {
      throw new ServiceUnavailableException(ACCOUNT_NOT_READABLE);
    }
    if (account === null) return;
    if (!account.signers.some((s) => s.key === address && s.weight >= account.medThreshold)) {
      throw new ForbiddenException(KEY_CANNOT_SIGN_ALONE);
    }
  }

  private async assertSameNetwork(): Promise<void> {
    if (this.networkChecked) return;
    const res = await this.get('/');
    if (!res.ok) throw new Error(`horizon answered ${res.status} when asked which network it is`);
    const body = (await res.json()) as { network_passphrase?: string };
    if (body.network_passphrase !== this.cfg.networkPassphrase) {
      throw new Error(
        'horizon is serving a different network than this anchor is configured for — ' +
          'every account would look absent and multisig verification would never run',
      );
    }
    this.networkChecked = true;
  }

  private get(path: string): Promise<Response> {
    const base = this.cfg.horizonUrl.replace(/\/+$/, '');
    return fetch(`${base}${path}`, {
      signal: AbortSignal.timeout(HORIZON_TIMEOUT_MS),
      redirect: 'error',
    });
  }
}
