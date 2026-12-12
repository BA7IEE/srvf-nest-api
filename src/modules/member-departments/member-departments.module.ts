import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../database/database.module';
import { AuditLogsModule } from '../audit-logs/audit-logs.module';
import { MembersModule } from '../members/members.module';
import { OrganizationsModule } from '../organizations/organizations.module';
import { PermissionsModule } from '../permissions/permissions.module';
import { MembershipsAdminController } from './memberships-admin.controller';
import { MembershipsController } from './memberships.controller';
import { MembershipsService } from './memberships.service';

@Module({
  imports: [DatabaseModule, PermissionsModule, AuditLogsModule, OrganizationsModule, MembersModule],
  controllers: [MembershipsController, MembershipsAdminController],
  providers: [MembershipsService],
})
export class MemberDepartmentsModule {}
