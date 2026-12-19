import { Logger, Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { AppConfigService } from '../config/app-config.service';
import { PersonModule } from '../person/person.module';
import { Sep12Controller } from './sep12.controller';
import { DiditWebhookController } from './didit-webhook.controller';
import { Sep12Service } from './sep12.service';
import { KYC_PROVIDER } from './kyc-provider';
import { StubKycProvider } from './stub-kyc-provider';
import { DiditKycProvider } from './didit-kyc-provider';
import { DiditRefusalsService } from '../monitoring/didit-refusals.service';

export function chooseKycProvider(cfg: AppConfigService, refusals: DiditRefusalsService) {
  if (cfg.diditApiKey.trim() && cfg.diditWorkflowId.trim()) {
    new Logger('Kyc').log(`identity verification runs through the provider, environment ${['live', 'sandbox'].includes(cfg.diditEnvironment) ? cfg.diditEnvironment : 'not recognised'}`);
    return new DiditKycProvider(cfg, refusals);
  }
  new Logger('Kyc').warn(
    'identity verification runs through the stub: no provider is configured, so no screening will ever happen',
  );
  refusals.workflowPerformsAml(false);
  return new StubKycProvider();
}

@Module({
  imports: [PrismaModule, PersonModule],
  controllers: [Sep12Controller, DiditWebhookController],
  providers: [Sep12Service, {
      provide: KYC_PROVIDER,
      inject: [AppConfigService, DiditRefusalsService],
      useFactory: (cfg: AppConfigService, refusals: DiditRefusalsService) =>
        chooseKycProvider(cfg, refusals),
    }],
  exports: [Sep12Service],
})
export class KycModule {}
