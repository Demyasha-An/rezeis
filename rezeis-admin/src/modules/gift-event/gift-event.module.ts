import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { GiftAdminController, GiftInternalController } from './gift-event.controller';
import { GiftEventService } from './gift-event.service';
import { GiftAccessService } from './gift-access.service';
import { GiftApprovalService } from './gift-approval.service';
import { GiftDrawService } from './gift-draw.service';
import { TelegramDirectModule } from '../notifications/telegram-direct.module';
import { SubscriptionTermService } from '../add-on-entitlements/services/subscription-term.service';

@Module({
  imports: [AuthModule, TelegramDirectModule],
  controllers: [GiftAdminController, GiftInternalController],
  providers: [
    GiftEventService,
    GiftAccessService,
    GiftApprovalService,
    GiftDrawService,
    SubscriptionTermService,
  ],
})
export class GiftEventModule {}
