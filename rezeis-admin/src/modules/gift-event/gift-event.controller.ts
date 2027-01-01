import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import { AdminJwtAuthGuard } from '../auth/guards/admin-jwt-auth.guard';
import { InternalAdminAuthGuard } from '../auth/guards/internal-admin-auth.guard';
import {
  RequireAllPermissions,
  RequirePermission,
} from '../rbac/decorators/require-permission.decorator';
import { CurrentAdmin } from '../auth/decorators/current-admin.decorator';
import type { CurrentAdminInterface } from '../auth/interfaces/current-admin.interface';
import { GiftApprovalService } from './gift-approval.service';
import { GiftDrawService } from './gift-draw.service';
import { RbacGuard } from '../rbac/guards/rbac.guard';
import { GiftEventService } from './gift-event.service';

@Controller('admin/gift-event')
@UseGuards(AdminJwtAuthGuard, RbacGuard)
@RequirePermission('settings', 'edit')
export class GiftAdminController {
  constructor(
    private readonly game: GiftEventService,
    private readonly approval: GiftApprovalService,
    private readonly prizes: GiftDrawService,
  ) {}

  @Post('approve')
  @HttpCode(200)
  @RequireAllPermissions(['settings', 'edit'], ['subscriptions', 'edit'])
  async approve(@Body() body: unknown, @CurrentAdmin() admin: CurrentAdminInterface) {
    await this.approval.approve(body, admin.id);
    return this.game.summary();
  }

  @Post('draw')
  @HttpCode(200)
  @RequireAllPermissions(['settings', 'edit'], ['promocodes', 'create'])
  async draw(@CurrentAdmin() admin: CurrentAdminInterface) {
    await this.prizes.draw(admin.id);
    return this.game.summary();
  }

  @Get()
  @Header('Cache-Control', 'private, no-store')
  summary(@Query('after') after?: string) {
    if (after === undefined) return this.game.summary();
    if (typeof after !== 'string' || !/^\d{1,10}$/.test(after) || Number(after) > 2147483647)
      throw new BadRequestException('invalid_cursor');
    return this.game.summary(Number(after));
  }

  @Post()
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  change(@Body() body: unknown) {
    return this.game.configure(body);
  }
}

@Controller('internal/gift-event')
@UseGuards(InternalAdminAuthGuard)
@SkipThrottle()
export class GiftInternalController {
  constructor(private readonly game: GiftEventService) {}

  @Post()
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  play(@Body() body: unknown) {
    return this.game.play(body);
  }
}
