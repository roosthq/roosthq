-- AlterTable
ALTER TABLE `LocalCalendar` ADD COLUMN `icsUrlEnc` TEXT NULL,
    ADD COLUMN `icsHost` VARCHAR(191) NULL,
    ADD COLUMN `icsSyncedAt` DATETIME(3) NULL,
    ADD COLUMN `icsStatus` VARCHAR(500) NULL;

-- AlterTable
ALTER TABLE `LocalEvent` ADD COLUMN `externalId` VARCHAR(255) NULL;
