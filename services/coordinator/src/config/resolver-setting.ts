import { Keypair, StrKey } from '@stellar/stellar-sdk';

type Settings = {
  resolverAddress?: string;
  contractAdminAddress?: string;
  adminAddresses?: string[];
  platformWallet?: string;
  attestorSecret?: string;
  refundSignerSecret?: string;
  sep10SigningKey?: string;
};

function publicKeyOf(secret: string | undefined): string | null {
  if (!secret) return null;
  try {
    return Keypair.fromSecret(secret).publicKey();
  } catch {
    return null;
  }
}

export function resolverSettingProblem(cfg: Settings): string | null {
  if (cfg.contractAdminAddress && !StrKey.isValidEd25519PublicKey(cfg.contractAdminAddress)) {
    return 'CONTRACT_ADMIN_ADDRESS is not a Stellar G address, and a value that cannot be read would silently weaken the overlap and drift checks';
  }
  const resolver = cfg.resolverAddress;
  if (!resolver) return null;
  if (!StrKey.isValidEd25519PublicKey(resolver)) {
    return 'RESOLVER_ADDRESS is not a Stellar G address, and a value that cannot be read must not be mistaken for a role grant';
  }
  if ((cfg.adminAddresses ?? []).includes(resolver)) {
    return 'RESOLVER_ADDRESS is also in ADMIN_ADDRESSES, so one login could attest a payment and judge the dispute about it';
  }
  const others: Array<[string, string | null | undefined]> = [
    ['CONTRACT_ADMIN_ADDRESS', cfg.contractAdminAddress],
    ['PLATFORM_WALLET', cfg.platformWallet],
    ['ATTESTOR_SECRET', publicKeyOf(cfg.attestorSecret)],
    ['REFUND_SIGNER_SECRET', publicKeyOf(cfg.refundSignerSecret)],
    ['SEP10_SIGNING_KEY', publicKeyOf(cfg.sep10SigningKey)],
  ];
  for (const [name, address] of others) {
    if (address && address === resolver) {
      return `RESOLVER_ADDRESS is the same account as ${name}, and the resolver must hold no other role`;
    }
  }
  return null;
}
