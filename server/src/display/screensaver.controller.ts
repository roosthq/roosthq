import { Body, Controller, Delete, Get, Param, Patch, Post, Query, Res, StreamableFile, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import { createReadStream } from 'fs';
import { AuthGuard } from '../auth/auth.guard';
import { CurrentUser } from '../auth/current-user.decorator';
import { SessionPayload } from '../auth/jwt';
import { DisplayOrUserGuard, FamilyCtx, FamilyContext } from './display-auth.guard';
import { DisplaysService } from './displays.service';
import { ScreensaverService } from './screensaver.service';

// Setting up the photo library: owner / family manager only (checked in the
// service). The settings that CHOOSE how a display uses it live on
// PATCH /displays/:id, next to the rest of a display's config.
@UseGuards(AuthGuard)
@Controller('screensaver')
export class ScreensaverAdminController {
  constructor(private svc: ScreensaverService) {}

  @Get()
  library(@CurrentUser() u: SessionPayload) {
    return this.svc.library(u.familyId);
  }

  @Post('albums')
  createAlbum(@CurrentUser() u: SessionPayload, @Body() body: { name: string }) {
    return this.svc.createAlbum(u.familyId, u.userId, body?.name);
  }

  @Patch('albums/:id')
  renameAlbum(@CurrentUser() u: SessionPayload, @Param('id') id: string, @Body() body: { name: string }) {
    return this.svc.renameAlbum(u.familyId, u.userId, id, body?.name);
  }

  @Delete('albums/:id')
  deleteAlbum(@CurrentUser() u: SessionPayload, @Param('id') id: string) {
    return this.svc.deleteAlbum(u.familyId, u.userId, id);
  }

  @Get('albums/:id/photos')
  albumPhotos(@CurrentUser() u: SessionPayload, @Param('id') id: string) {
    return this.svc.listAlbumPhotos(u.familyId, id);
  }

  @Post('photos')
  addPhoto(
    @CurrentUser() u: SessionPayload,
    @Body() body: { albumId?: string | null; kind?: string; image: string; thumb?: string; takenAt?: string | null },
  ) {
    return this.svc.addPhoto(u.familyId, u.userId, body ?? ({} as never));
  }

  @Delete('photos/:id')
  removePhoto(@CurrentUser() u: SessionPayload, @Param('id') id: string) {
    return this.svc.removePhoto(u.familyId, u.userId, id);
  }
}

// What the kiosk reads. Display token OR a signed-in session, like the rest of
// /display/* - the session path is what lets the Settings page show thumbnails.
@UseGuards(DisplayOrUserGuard)
@Controller('display/screensaver')
export class ScreensaverDisplayController {
  constructor(
    private svc: ScreensaverService,
    private displays: DisplaysService,
  ) {}

  // The photos THIS display should play (its chosen albums, or all of them).
  @Get('photos')
  async photos(@FamilyCtx() ctx: FamilyContext, @Query('config') config?: string) {
    const resolved = await this.displays.resolveConfig(ctx.familyId, ctx.displayConfigId ?? config);
    return { photos: await this.svc.displayPhotos(ctx.familyId, resolved.screensaver.albumIds) };
  }

  // The image itself. A photo's bytes never change for its id, so let the
  // browser keep it - a kiosk replaying the same 200 photos all week fetches
  // each one once. `private`: the URL carries a display token.
  @Get('photo/:id')
  async photo(
    @FamilyCtx() ctx: FamilyContext,
    @Param('id') id: string,
    @Query('size') size: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ) {
    const { file, length } = await this.svc.fileFor(ctx.familyId, id, size);
    res.set({
      'Content-Type': 'image/jpeg',
      'Content-Length': String(length),
      'Cache-Control': 'private, max-age=31536000, immutable',
    });
    return new StreamableFile(createReadStream(file));
  }
}
