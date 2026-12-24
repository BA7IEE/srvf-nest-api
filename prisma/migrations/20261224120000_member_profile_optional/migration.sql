-- 档案缺项不回填。email 与 volunteerNo 原已可空，队员主档和登录账号不变。
-- 旧客户端声明以下六列非空。全部读取端升级前不能写入新空值。
ALTER TABLE "MemberProfile"
    ALTER COLUMN "genderCode" DROP NOT NULL,
    ALTER COLUMN "birthDate" DROP NOT NULL,
    ALTER COLUMN "documentTypeCode" DROP NOT NULL,
    ALTER COLUMN "documentNumber" DROP NOT NULL,
    ALTER COLUMN "mobile" DROP NOT NULL,
    ALTER COLUMN "privacyConsentSigned" DROP NOT NULL,
    ADD CONSTRAINT "MemberProfile_documentNumber_requires_type"
        CHECK ("documentNumber" IS NULL OR "documentTypeCode" IS NOT NULL);
