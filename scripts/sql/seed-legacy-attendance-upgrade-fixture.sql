-- Synthetic upgrade input only. Run against the seeded PREDECESSOR schema.
-- psql -X -v ON_ERROR_STOP=1 -d srv38_upgrade_fixture -f scripts/sql/seed-legacy-attendance-upgrade-fixture.sql
BEGIN;
DO $fixture$
BEGIN
  IF current_database() <> 'srv38_upgrade_fixture' OR to_regclass('public."AttendanceSheet"') IS NULL THEN
    RAISE EXCEPTION 'requires the disposable srv38_upgrade_fixture database on the predecessor schema';
  END IF;
  IF NOT EXISTS (SELECT FROM permissions WHERE code = 'attendance.approve.sheet') THEN
    RAISE EXCEPTION 'seed the predecessor permissions first';
  END IF;
END;
$fixture$;

INSERT INTO "Organization" (id, name, "nodeTypeCode", "updatedAt")
VALUES ('srv38-org', 'Synthetic retirement fixture', 'group', now());
INSERT INTO "Member" (id, "memberNo", "realName", "memberSinceDate", "memberOriginCode", "updatedAt")
VALUES ('srv38-member', 'SRV38-FIXTURE', 'Synthetic fixture', '2020-01-01', 'other', now());
INSERT INTO "User" (id, username, "passwordHash", "memberId", "updatedAt")
VALUES ('srv38-user', 'srv38-synthetic-fixture', 'disabled-fixture-not-a-hash', 'srv38-member', now());
INSERT INTO "Activity" (id, title, "activityTypeCode", "organizationId", "startAt", "endAt",
                        location, "statusCode", "updatedAt")
VALUES ('srv38-activity', 'Synthetic legacy activity', 'training', 'srv38-org',
        '2020-03-10 08:00', '2020-03-10 12:00', 'Fixture', 'completed', now());
INSERT INTO "ActivityRegistration" (id, "activityId", "memberId", "statusCode", "updatedAt")
VALUES ('srv38-registration', 'srv38-activity', 'srv38-member', 'pass', now());
INSERT INTO "AttendanceSheet" (id, "activityId", "submitterUserId", "statusCode", "updatedAt")
VALUES ('srv38-sheet', 'srv38-activity', 'srv38-user', 'approved', now());
INSERT INTO "AttendanceRecord" (id, "sheetId", "memberId", "roleCode", "checkInAt", "checkOutAt",
                                "serviceHours", "attendanceStatusCode", "registrationId",
                                "contributionPoints", "updatedAt")
VALUES ('srv38-record', 'srv38-sheet', 'srv38-member', 'member', '2020-03-10 08:00',
        '2020-03-10 12:00', 4, 'present', 'srv38-registration', 2, now());
INSERT INTO activity_check_ins (id, "activityId", "memberId", "registrationId",
                                "checkInAt", "checkOutAt", "geoVerified", "updatedAt")
VALUES ('srv38-check-in', 'srv38-activity', 'srv38-member', 'srv38-registration',
        '2020-03-10 08:00', '2020-03-10 12:00', false, now());
SELECT 'legacy sheet, record, activity-level check-in', 1 AS fixture_rows_each;
COMMIT;
