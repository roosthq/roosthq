-- AlterTable
ALTER TABLE `Prize` ADD COLUMN `archivedAt` DATETIME(3) NULL,
    ADD COLUMN `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    ADD COLUMN `suggestionResolvedAt` DATETIME(3) NULL,
    ADD COLUMN `suggestionResolvedById` VARCHAR(191) NULL,
    ADD COLUMN `suggestionStatus` VARCHAR(191) NULL;

-- Backfill the request lifecycle for what already exists. A prize that is
-- still a pending suggestion is PENDING; one a kid suggested that has since
-- been reviewed into the store is APPROVED (declined ones were deleted back
-- then, so there is no DENIED history to recover). Archived prizes get an
-- archive time so the new per-section archives have something to sort by.
UPDATE `Prize` SET `suggestionStatus` = 'PENDING' WHERE `suggested` = true;
UPDATE `Prize` SET `suggestionStatus` = 'APPROVED' WHERE `suggested` = false AND `suggestedById` IS NOT NULL;
UPDATE `Prize` SET `archivedAt` = CURRENT_TIMESTAMP(3) WHERE `archived` = true;

-- CreateIndex
CREATE INDEX `Prize_familyId_suggestionStatus_idx` ON `Prize`(`familyId`, `suggestionStatus`);

-- CreateIndex
CREATE INDEX `Prize_familyId_archived_idx` ON `Prize`(`familyId`, `archived`);
