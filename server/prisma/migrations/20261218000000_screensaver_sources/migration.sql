-- AlterTable
ALTER TABLE `ScreensaverPhoto` ADD COLUMN `externalId` VARCHAR(191) NULL,
    ADD COLUMN `source` VARCHAR(191) NOT NULL DEFAULT 'UPLOAD',
    ADD COLUMN `sourceRef` VARCHAR(191) NULL;

-- CreateTable
CREATE TABLE `ScreensaverUploadLink` (
    `id` VARCHAR(191) NOT NULL,
    `familyId` VARCHAR(191) NOT NULL,
    `albumId` VARCHAR(191) NOT NULL,
    `tokenHash` VARCHAR(191) NOT NULL,
    `expiresAt` DATETIME(3) NOT NULL,
    `revokedAt` DATETIME(3) NULL,
    `uploadCount` INTEGER NOT NULL DEFAULT 0,
    `createdById` VARCHAR(191) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `ScreensaverUploadLink_tokenHash_key`(`tokenHash`),
    INDEX `ScreensaverUploadLink_familyId_idx`(`familyId`),
    INDEX `ScreensaverUploadLink_albumId_idx`(`albumId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `ScreensaverSource` (
    `id` VARCHAR(191) NOT NULL,
    `familyId` VARCHAR(191) NOT NULL,
    `albumId` VARCHAR(191) NOT NULL,
    `type` VARCHAR(191) NOT NULL,
    `name` VARCHAR(191) NOT NULL,
    `baseUrl` VARCHAR(191) NULL,
    `apiKeyEnc` TEXT NULL,
    `externalAlbumId` VARCHAR(191) NULL,
    `lastSyncAt` DATETIME(3) NULL,
    `lastStatus` TEXT NULL,
    `createdById` VARCHAR(191) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `ScreensaverSource_familyId_idx`(`familyId`),
    INDEX `ScreensaverSource_albumId_idx`(`albumId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateIndex
CREATE INDEX `ScreensaverPhoto_familyId_source_sourceRef_idx` ON `ScreensaverPhoto`(`familyId`, `source`, `sourceRef`);

-- AddForeignKey
ALTER TABLE `ScreensaverUploadLink` ADD CONSTRAINT `ScreensaverUploadLink_familyId_fkey` FOREIGN KEY (`familyId`) REFERENCES `Family`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `ScreensaverUploadLink` ADD CONSTRAINT `ScreensaverUploadLink_albumId_fkey` FOREIGN KEY (`albumId`) REFERENCES `ScreensaverAlbum`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `ScreensaverSource` ADD CONSTRAINT `ScreensaverSource_familyId_fkey` FOREIGN KEY (`familyId`) REFERENCES `Family`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `ScreensaverSource` ADD CONSTRAINT `ScreensaverSource_albumId_fkey` FOREIGN KEY (`albumId`) REFERENCES `ScreensaverAlbum`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

