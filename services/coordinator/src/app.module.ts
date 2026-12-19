import { Module, Controller, Get } from '@nestjs/common';
import { APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { ScheduleModule } from '@nestjs/schedule';
import { ThrottlerModule } from '@nestjs/throttler';
import { HeartbeatThrottlerGuard } from './lp/heartbeat-throttler.guard';
import { TokenClassInterceptor } from './auth/token-class.interceptor';
import { Sep10Module } from './sep10/sep10.module';
import { AppConfigModule } from './config/config.module';
import { OutboxModule } from './outbox/outbox.module';
import { StorageModule } from './storage/storage.module';
import { MaintenanceModule } from './maintenance/maintenance.module';
import { IndexerModule } from './indexer/indexer.module';
import { NotificationModule } from './notification/notification.module';
import { MonitoringModule } from './monitoring/monitoring.module';
import { PrismaModule } from './prisma/prisma.module';
import { KycModule } from './kyc/kyc.module';
import { Sep24Module } from './sep24/sep24.module';
import { AuthModule } from './auth/auth.module';
import { StellarModule } from './stellar/stellar.module';
import { RateModule } from './rate/rate.module';
import { MarketModule } from './market/market.module';
import { LpModule } from './lp/lp.module';
import { AdminModule } from './admin/admin.module';
import { MatchingModule } from './matching/matching.module';
import { OrderModule } from './order/order.module';
import { ReputationModule } from './reputation/reputation.module';
import { ProfileModule } from './profile/profile.module';
import { RealtimeModule } from './realtime/realtime.module';
import { EmailModule } from './email/email.module';

@Controller('health')
class HealthController {
  @Get() ok() { return { status: 'ok' }; }
}

export const RATE_LIMIT_POLICY = [{ ttl: 60000, limit: 60, blockDuration: 60_000 }];

@Module({
  imports: [EmailModule,
    Sep10Module,
    OutboxModule,

    ThrottlerModule.forRoot(RATE_LIMIT_POLICY),
    ScheduleModule.forRoot(),
    MaintenanceModule,
    RealtimeModule,
    IndexerModule,
    NotificationModule,
    MonitoringModule,
    AppConfigModule,
    StorageModule,
    PrismaModule,
    KycModule,
    Sep24Module,
    ReputationModule,
    AuthModule,
    StellarModule,
    RateModule,
    MarketModule,
    LpModule,
    AdminModule,
    MatchingModule,
    OrderModule,
    ProfileModule,
  ],
  controllers: [HealthController],
  providers: [
    {
      provide: APP_GUARD,
      useClass: HeartbeatThrottlerGuard,
    },
    {
      provide: APP_INTERCEPTOR,
      useClass: TokenClassInterceptor,
    },
  ],
})
export class AppModule {}
