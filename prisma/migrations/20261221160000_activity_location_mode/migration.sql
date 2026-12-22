-- Historical rows stay readable without synthesizing a location or coordinates.
ALTER TABLE "Activity"
  ADD COLUMN "isOnline" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "locationSupplement" TEXT;
ALTER TABLE "ActivitySession" ADD COLUMN "locationSupplement" TEXT;
ALTER TABLE "ActivitySeriesRevision"
  ADD COLUMN "isOnline" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "locationLongitude" DECIMAL(10,7),
  ADD COLUMN "locationLatitude" DECIMAL(10,7),
  ADD COLUMN "locationSupplement" TEXT;

-- Unowned legacy snapshots remain unclaimed. User IDs come from the active session only.
ALTER TABLE "PlacePreset"
  ADD COLUMN "ownerUserId" TEXT,
  ADD COLUMN "archivedAt" TIMESTAMP(3);
CREATE UNIQUE INDEX "PlacePreset_ownerUserId_longitude_latitude_key"
  ON "PlacePreset"("ownerUserId", "longitude", "latitude");
