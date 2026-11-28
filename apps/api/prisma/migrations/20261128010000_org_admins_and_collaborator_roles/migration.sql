-- AlterTable
ALTER TABLE "User" ADD COLUMN     "externalRole" "Role" NOT NULL DEFAULT 'VIEWER',
ADD COLUMN     "orgAdmin" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "roleBeforeOrgAdmin" "Role";
