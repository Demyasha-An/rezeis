import { Body, Controller, Get, Header, HttpCode, Post, UseGuards } from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import { AdminJwtAuthGuard } from '../auth/guards/admin-jwt-auth.guard';
import { InternalAdminAuthGuard } from '../auth/guards/internal-admin-auth.guard';
import { RequirePermission } from '../rbac/decorators/require-permission.decorator';
import { RbacGuard } from '../rbac/guards/rbac.guard';
import { GiftEventService } from './gift-event.service';

@Controller('admin/gift-event')
@UseGuards(AdminJwtAuthGuard, RbacGuard)
@RequirePermission('settings', 'edit')
export class GiftAdminController {
  constructor(private readonly game: GiftEventService) {}

  @Get()
  @Header('Cache-Control', 'private, no-store')
  summary() {
    return this.game.summary();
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
