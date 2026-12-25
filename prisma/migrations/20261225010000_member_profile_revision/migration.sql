-- 既有档案从版本 0 开始，无须回写业务字段。单行版本独立于 updatedAt 的毫秒精度。
BEGIN;
ALTER TABLE "MemberProfile"
  ADD COLUMN "revision" INTEGER NOT NULL DEFAULT 0,
  ADD CONSTRAINT "MemberProfile_revision_nonnegative" CHECK ("revision" >= 0);

-- 所有更新来源使用同一个计数器。忽略调用方对版本的赋值，事务回滚时不推进。
CREATE FUNCTION srvf_advance_member_profile_revision() RETURNS TRIGGER
LANGUAGE plpgsql AS $$
BEGIN
  NEW."revision" := OLD."revision" + 1;
  RETURN NEW;
END;
$$;
CREATE TRIGGER member_profile_advance_revision
  BEFORE UPDATE ON "MemberProfile" FOR EACH ROW
  EXECUTE FUNCTION srvf_advance_member_profile_revision();
COMMIT;
