CREATE TYPE "ActivityInitiationMode" AS ENUM ('A', 'B');

ALTER TABLE "Organization" ADD COLUMN "activityInitiationMode" "ActivityInitiationMode";
