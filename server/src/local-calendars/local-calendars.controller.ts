import { Body, Controller, Delete, Get, Param, Patch, Post, Put, UseGuards } from '@nestjs/common';
import { AuthGuard } from '../auth/auth.guard';
import { CurrentUser } from '../auth/current-user.decorator';
import { SessionPayload } from '../auth/jwt';
import { LocalCalendarInput, LocalCalendarsService } from './local-calendars.service';
import { IcsSubscriptionsService, SubscribeInput } from './ics-subscriptions.service';

@UseGuards(AuthGuard)
@Controller('local-calendars')
export class LocalCalendarsController {
  constructor(
    private local: LocalCalendarsService,
    private subs: IcsSubscriptionsService,
  ) {}

  @Get()
  list(@CurrentUser() u: SessionPayload) {
    return this.local.listForFamily(u.familyId);
  }

  // Follow a public iCal/ICS link (iCloud, Outlook, a school site, ...).
  @Post('subscribe')
  subscribe(@CurrentUser() u: SessionPayload, @Body() body: SubscribeInput) {
    return this.subs.subscribe(u.familyId, u.userId, body);
  }

  @Post(':id/sync')
  sync(@CurrentUser() u: SessionPayload, @Param('id') id: string) {
    return this.subs.syncNow(u.familyId, u.userId, id);
  }

  @Put(':id/subscription')
  changeLink(@CurrentUser() u: SessionPayload, @Param('id') id: string, @Body() body: { url: string }) {
    return this.subs.changeUrl(u.familyId, u.userId, id, body.url);
  }

  @Post()
  create(@CurrentUser() u: SessionPayload, @Body() body: LocalCalendarInput) {
    return this.local.create(u.familyId, u.userId, body);
  }

  @Patch(':id')
  update(@CurrentUser() u: SessionPayload, @Param('id') id: string, @Body() body: Partial<LocalCalendarInput>) {
    return this.local.update(u.familyId, u.userId, id, body);
  }

  @Delete(':id')
  remove(@CurrentUser() u: SessionPayload, @Param('id') id: string) {
    return this.local.remove(u.familyId, u.userId, id);
  }
}
