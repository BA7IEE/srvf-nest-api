-- 只扩展元数据。职务、适用范围、规则及任职级授权另行审查，不随迁移写入。
ALTER TYPE "PositionCategory" ADD VALUE 'TECHNICAL';

ALTER TABLE "organization_positions" ADD COLUMN "applicableOrganizationId" TEXT;

CREATE INDEX "organization_positions_applicableOrganizationId_idx"
    ON "organization_positions"("applicableOrganizationId");

ALTER TABLE "organization_positions"
    ADD CONSTRAINT "organization_positions_applicableOrganizationId_fkey"
    FOREIGN KEY ("applicableOrganizationId") REFERENCES "Organization"("id")
    ON DELETE RESTRICT ON UPDATE RESTRICT;
