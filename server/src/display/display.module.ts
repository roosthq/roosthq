import { Module } from '@nestjs/common';
import { DisplayController } from './display.controller';
import { DisplaysController } from './displays.controller';
import { PhotoDropController, ScreensaverAdminController, ScreensaverDisplayController } from './screensaver.controller';
import { ScreensaverService } from './screensaver.service';
import { ScreensaverLinksService } from './screensaver-links.service';
import { ScreensaverSourcesService } from './screensaver-sources.service';
import { DisplayService } from './display.service';
import { DisplaysService } from './displays.service';
import { DisplayEventsModule } from './display-events.module';
import { DisplayTokenService } from './display-token.service';
import { DisplayOrUserGuard } from './display-auth.guard';
import { CalendarsService } from '../calendars/calendars.service';
import { GoogleService } from '../google/google.service';
import { PrismaService } from '../prisma.service';
import { NotificationsModule } from '../notifications/notifications.module';
import { LocalCalendarsModule } from '../local-calendars/local-calendars.module';
import { ChoresModule } from '../chores/chores.module';
import { HouseholdModule } from '../household/household.module';
import { FamilyModule } from '../family/family.module';
import { HolidaysModule } from '../holidays/holidays.module';
import { SoundsModule } from '../sounds/sounds.module';
import { IconsModule } from '../icons/icons.module';

@Module({
  imports: [
    NotificationsModule,
    LocalCalendarsModule,
    DisplayEventsModule,
    ChoresModule,
    HolidaysModule,
    HouseholdModule,
    FamilyModule,
    SoundsModule,
    IconsModule,
  ],
  controllers: [DisplayController, DisplaysController, ScreensaverAdminController, ScreensaverDisplayController, PhotoDropController],
  providers: [
    DisplayService,
    DisplaysService,
    DisplayTokenService,
    DisplayOrUserGuard,
    ScreensaverService,
    ScreensaverLinksService,
    ScreensaverSourcesService,
    CalendarsService,
    GoogleService,
    PrismaService,
  ],
})
export class DisplayModule {}
