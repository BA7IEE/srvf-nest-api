import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../database/database.module';
import { AuditLogsModule } from '../audit-logs/audit-logs.module';
import { ActivitiesModule } from '../activities/activities.module';
import { AuthzModule } from '../authz/authz.module';
import { OrganizationsModule } from '../organizations/organizations.module';
import { PermissionsModule } from '../permissions/permissions.module';
import { MemberAuditRecorder } from './member-audit-recorder';
import { MemberReferenceResolver } from './member-reference-resolver';
import { UsersModule } from '../users/users.module';
import {
  GroupRosterController,
  AppGroupRosterController,
  SupervisedRosterController,
  AppSupervisedRosterController,
} from './group-roster.controller';
import { GroupRosterService } from './group-roster.service';
import { GroupRosterQueryService } from './group-roster-query.service';
import { AuthModule } from '../auth/auth.module';
import { SmsModule } from '../sms/sms.module';
import { MemberLoginPhoneController } from './member-login-phone.controller';
import { MemberLoginPhoneService } from './member-login-phone.service';
import { MembersController } from './members.controller';
import { MembersQueryService } from './members-query.service';
import { MemberAccessService } from './member-access.service';
import { MemberGrantReceiptService } from './member-grant-receipt.service';
import { MemberAccountService } from './member-account.service';
import { AttachmentsModule } from '../attachments/attachments.module';
import { MemberOfficialPortraitService } from './member-official-portrait.service';
import { MembersService } from './members.service';

// Slow-4 T2(2026-06-11):imports PermissionsModule 供 MembersService 注入 RbacService
// (沿 P0-F contribution-rules 范本;评审稿 docs/archive/reviews/slow4-rbac-business-face-review.md §3.1)。
// F1/A1(路线图 §4;D7 拍板):imports OrganizationsModule 供注入 OrganizationsService,
// 复用其 queryDescendantOrgIds() 只读 helper 展开 includeDescendants(closure 非判权)。
// F4/D 组(2026-07-04):exports MembersService 供 member-departments 模块组织轴队员下拉
// (organizations/:orgId/members/options)复用 options() 同一份投影与过滤(sugar 端点,零第二套查询逻辑)。
// 队员账号闭环 v1(2026-07-07):imports AuditLogsModule 供 grantAccount() 写 audit
// (`member.account-granted`;沿 users/recruitment 模块同款 DI 范式)。
@Module({
  imports: [
    // issue #1055 T4:队员标准照走 attachments 导出的可信 facade;
    // 只依赖那一个面(AccessService / Orchestrator 都没导出,拿不到它们正是边界本身)。
    AttachmentsModule,
    DatabaseModule,
    AuthModule,
    UsersModule,
    SmsModule,
    PermissionsModule,
    AuthzModule,
    OrganizationsModule,
    AuditLogsModule,
    ActivitiesModule,
  ],
  controllers: [
    MembersController,
    MemberLoginPhoneController,
    GroupRosterController,
    AppGroupRosterController,
    SupervisedRosterController,
    AppSupervisedRosterController,
  ],
  // Phase 6-B 第一刀(2026-08-15):MembersQueryService = 读侧查询构造边界(§3.2)。
  // 只在本模块内被 MembersService 注入,不 exports —— 跨模块复用仍走 MembersService.options()
  // 那一个入口(F4/D 组既有约定),避免第二条绕过判权腿的读路径。
  // Phase 6-B 第二刀:MemberAuditRecorder = 6 个 audit 事件的 payload 组装边界(§3.5)。
  // 只注入 AuditLogsService,tx 由调用方透传,事务边界仍归 MembersService。
  // issue #1048 T3:MemberReferenceResolver = 「给机器确认人」的唯一入口(§5.2)。
  // **exports 它是刻意的**:跨模块解析队员引用必须走这一个口子,而它的 `resolve()`
  // 把 `currentUser` 设成必填形参、方法体第一件事就是解析可见组织范围 ——
  // 没有"免范围"的重载,调用方结构上无法绕过 scoped authz(规则 5)。
  providers: [
    MemberOfficialPortraitService,
    MemberAccessService,
    MemberAccountService,
    MemberGrantReceiptService,
    MemberLoginPhoneService,
    GroupRosterService,
    GroupRosterQueryService,
    MembersService,
    MembersQueryService,
    MemberAuditRecorder,
    MemberReferenceResolver,
  ],
  exports: [MembersService, MemberReferenceResolver],
})
export class MembersModule {}
