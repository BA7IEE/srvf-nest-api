import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../database/database.module';
import { AuditLogsModule } from '../audit-logs/audit-logs.module';
import { AuthzModule } from '../authz/authz.module';
import { PermissionsModule } from '../permissions/permissions.module';
import { MemberProfilesController } from './member-profiles.controller';
import { MemberQualificationFactsService } from './member-qualification-facts.service';
import { MemberProfilesService } from './member-profiles.service';

// Slow-4 T2(2026-06-11):imports PermissionsModule 供 MemberProfilesService 注入 RbacService
// (沿 P0-F contribution-rules 范本;评审稿 docs/archive/reviews/slow4-rbac-business-face-review.md §3.2)。
// 敏感读取统一落库:imports AuditLogsModule,findOne 查询后 fail-closed 写 profile.read.other。
@Module({
  imports: [DatabaseModule, AuditLogsModule, PermissionsModule, AuthzModule],
  controllers: [MemberProfilesController],
  providers: [MemberProfilesService, MemberQualificationFactsService],
  exports: [MemberQualificationFactsService],
})
export class MemberProfilesModule {}
