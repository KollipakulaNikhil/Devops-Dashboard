-- AlterTable
ALTER TABLE "User" ADD COLUMN     "accessCheckedAt" TIMESTAMP(3),
ADD COLUMN     "external" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "repoAccess" TEXT[] DEFAULT ARRAY[]::TEXT[];
