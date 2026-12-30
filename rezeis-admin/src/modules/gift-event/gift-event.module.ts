import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { GiftAdminController, GiftInternalController } from './gift-event.controller';
import { GiftEventService } from './gift-event.service';

@Module({
  imports: [AuthModule],
  controllers: [GiftAdminController, GiftInternalController],
  providers: [GiftEventService],
})
export class GiftEventModule {}
