-- 只追加受控的处理进度。无历史回填、不复制号码、登录与认证不读取此表。
BEGIN;
CREATE TABLE "MemberAccountGrantItem" (
  "operationHash" VARCHAR(64) NOT NULL,
  "ordinal" SMALLINT NOT NULL,
  "actorUserId" TEXT NOT NULL,
  "memberId" TEXT NOT NULL,
  "intentTag" VARCHAR(64) NOT NULL,
  "stage" TEXT NOT NULL DEFAULT 'pending',
  "grantedUserId" TEXT,
  "verifiedAt" TIMESTAMP(3),
  "reviewedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "MemberAccountGrantItem_pkey" PRIMARY KEY ("operationHash","memberId"),
  CONSTRAINT "MemberAccountGrantItem_actorUserId_fkey" FOREIGN KEY ("actorUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "MemberAccountGrantItem_memberId_fkey" FOREIGN KEY ("memberId") REFERENCES "Member"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "MemberAccountGrantItem_grantedUserId_fkey" FOREIGN KEY ("grantedUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "MemberAccountGrantItem_input" CHECK (
    "ordinal" BETWEEN 1 AND 200 AND "operationHash" ~ '^[0-9a-f]{64}$' AND "intentTag" ~ '^[0-9a-f]{64}$'
  ),
  CONSTRAINT "MemberAccountGrantItem_outcome" CHECK (
    "stage" IN ('pending','interrupted','reviewed','retrying','granted','occupied','blocked')
    AND (("stage" = 'granted') = ("grantedUserId" IS NOT NULL))
    AND (("stage" = 'granted') = ("verifiedAt" IS NOT NULL))
    AND ("stage" NOT IN ('reviewed','retrying') OR "reviewedAt" IS NOT NULL)
    AND ("stage" <> 'pending' OR "reviewedAt" IS NULL)
  )
);
-- 首次请求原子保留从 1 开始的行序，即使所有目标被替换也不能再次占用同一个批次。
CREATE UNIQUE INDEX "MemberAccountGrantItem_operationHash_ordinal_key" ON "MemberAccountGrantItem"("operationHash","ordinal");
CREATE UNIQUE INDEX "MemberAccountGrantItem_grantedUserId_key" ON "MemberAccountGrantItem"("grantedUserId");
CREATE INDEX "MemberAccountGrantItem_actorUserId_createdAt_idx" ON "MemberAccountGrantItem"("actorUserId","createdAt");
CREATE INDEX "MemberAccountGrantItem_memberId_idx" ON "MemberAccountGrantItem"("memberId");
COMMIT;
