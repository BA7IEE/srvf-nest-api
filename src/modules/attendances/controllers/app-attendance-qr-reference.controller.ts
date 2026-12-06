import { Body, Controller, Header, HttpCode, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiProperty, ApiTags } from '@nestjs/swagger';
import { IsString, Length } from 'class-validator';

import {
  ApiBizErrorResponse,
  ApiWrappedOkResponse,
} from '../../../common/decorators/api-response.decorator';
import {
  CurrentUser,
  type CurrentUserPayload,
} from '../../../common/decorators/current-user.decorator';
import { LoginScoped } from '../../../common/decorators/route-authz.decorator';
import { BizCode } from '../../../common/exceptions/biz-code.constant';
import { BizException } from '../../../common/exceptions/biz.exception';
import { AppIdentityResolver } from '../../users/app-identity.resolver';
import { AttendancePunchCommandService } from '../attendance-punch-command.service';

class ResolveAttendanceQrReferenceDto {
  @ApiProperty({ minLength: 1, maxLength: 4096, description: '扫码获得的短时引用' })
  @IsString()
  @Length(1, 4096)
  qrToken!: string;
}

class ResolvedAttendanceQrReferenceDto {
  @ApiProperty()
  activityId!: string;
  @ApiProperty()
  sessionId!: string;
  @ApiProperty({ enum: ['check_in', 'check_out'] })
  actionCode!: 'check_in' | 'check_out';
}

@ApiTags('Mobile - My Activity Punches')
@ApiBearerAuth()
@Controller('app/v1/my/attendance/qr-reference')
export class AppAttendanceQrReferenceController {
  constructor(
    private readonly identity: AppIdentityResolver,
    private readonly command: AttendancePunchCommandService,
  ) {}

  @Post('resolve')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @LoginScoped({
    admission: 'app-member',
    require: 'all',
    scopes: ['self'],
    engine: 'authz-scoped',
  })
  @ApiOperation({ summary: '只读解析本人可参加的短时考勤码 [auth]' })
  @ApiWrappedOkResponse(ResolvedAttendanceQrReferenceDto)
  @ApiBizErrorResponse(
    BizCode.BAD_REQUEST,
    BizCode.UNAUTHORIZED,
    BizCode.FORBIDDEN,
    BizCode.ATTENDANCE_QR_NOT_FOUND,
  )
  async resolve(
    @Body() dto: ResolveAttendanceQrReferenceDto,
    @CurrentUser() user: CurrentUserPayload,
  ): Promise<ResolvedAttendanceQrReferenceDto> {
    const access = await this.identity.resolve(user);
    if (!access.canUseApp || !access.member) throw new BizException(BizCode.FORBIDDEN);
    return this.command.resolveShortQrReference(dto.qrToken, user);
  }
}
