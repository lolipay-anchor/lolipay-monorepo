import { Injectable } from '@nestjs/common';
import type { Alert } from '../monitoring/alerts.service';
import { AppConfigService } from './app-config.service';
import { StellarReadService } from '../stellar/stellar-read.service';

export const CONTRACT_ROLES_FAMILY = 'contract_roles_mismatch';

@Injectable()
export class ContractRolesDriftService {
  constructor(
    private readonly chain: StellarReadService,
    private readonly cfg: AppConfigService,
  ) {}

  async alerts(incomplete: Set<string>): Promise<Alert[]> {
    const wantResolver = this.cfg.resolverAddress;
    const wantAdmin = this.cfg.contractAdminAddress;
    if (!wantResolver && !wantAdmin) return [];

    const out: Alert[] = [];
    const urgent = (key: string, fingerprint: string, text: string) =>
      out.push({ key: `${CONTRACT_ROLES_FAMILY}:${key}`, fingerprint, urgency: 'urgent', text });

    if (!wantResolver || !wantAdmin) {
      urgent(
        'settings',
        wantResolver ? 'no-admin' : 'no-resolver',
        `only one of RESOLVER_ADDRESS and CONTRACT_ADMIN_ADDRESS is set, so the contract roles cannot be compared with what the contracts say`,
      );
    }

    const consoleAdmins = new Set(this.cfg.adminAddresses);
    const contracts: Array<[string, string]> = [
      ['escrow', this.cfg.escrowContractId],
      ['staking', this.cfg.stakingContractId],
    ];
    for (const [name, id] of contracts) {
      let signers: { resolver: string; admin: string };
      try {
        signers = await this.chain.readDisputeSigners(id);
      } catch {
        incomplete.add(CONTRACT_ROLES_FAMILY);
        continue;
      }
      if (wantAdmin && signers.admin !== wantAdmin) {
        urgent(`${name}:admin`, signers.admin, `the ${name} contract names ${signers.admin} as its admin, not the address in CONTRACT_ADMIN_ADDRESS`);
      }
      if (wantResolver && signers.resolver !== wantResolver) {
        urgent(`${name}:resolver`, signers.resolver, `the ${name} contract names ${signers.resolver} as its resolver, not the address in RESOLVER_ADDRESS`);
      }
      for (const [role, address] of [['admin', signers.admin], ['resolver', signers.resolver]] as const) {
        if (consoleAdmins.has(address)) {
          urgent(`console:${name}:${role}`, address, `the ${name} contract's ${role} ${address} is also in ADMIN_ADDRESSES, so one console login could attest a payment and judge the dispute about it`);
        }
      }
    }
    return out;
  }
}
