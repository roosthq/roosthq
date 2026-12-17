-- AlterTable
ALTER TABLE `DisplayConfig` ADD COLUMN `screensaver` JSON NULL;

-- CreateTable
CREATE TABLE `ScreensaverAlbum` (
    `id` VARCHAR(191) NOT NULL,
    `familyId` VARCHAR(191) NOT NULL,
    `name` VARCHAR(191) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `ScreensaverAlbum_familyId_idx`(`familyId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `ScreensaverPhoto` (
    `id` VARCHAR(191) NOT NULL,
    `familyId` VARCHAR(191) NOT NULL,
    `albumId` VARCHAR(191) NULL,
    `kind` VARCHAR(191) NOT NULL DEFAULT 'PHOTO',
    `mime` VARCHAR(191) NOT NULL,
    `width` INTEGER NOT NULL,
    `height` INTEGER NOT NULL,
    `bytes` INTEGER NOT NULL,
    `takenAt` DATETIME(3) NULL,
    `createdById` VARCHAR(191) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `ScreensaverPhoto_familyId_kind_idx`(`familyId`, `kind`),
    INDEX `ScreensaverPhoto_albumId_idx`(`albumId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `ScreensaverAlbum` ADD CONSTRAINT `ScreensaverAlbum_familyId_fkey` FOREIGN KEY (`familyId`) REFERENCES `Family`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `ScreensaverPhoto` ADD CONSTRAINT `ScreensaverPhoto_familyId_fkey` FOREIGN KEY (`familyId`) REFERENCES `Family`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `ScreensaverPhoto` ADD CONSTRAINT `ScreensaverPhoto_albumId_fkey` FOREIGN KEY (`albumId`) REFERENCES `ScreensaverAlbum`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
