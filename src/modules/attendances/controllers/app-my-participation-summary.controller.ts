import { Controller, Get } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  ApiBizErrorResponse,
  ApiWrappedOkResponse,
} from '../../../common/decorators/api-response.decorator';
import {
  CurrentUser,
  type CurrentUserPayload,
} from '../../../common/decorators/current-user.decorator';
import { BizCode } from '../../../common/exceptions/biz-code.constant';
import { AppMyParticipationSummaryDto } from '../dto/app/app-my-participation-summary.dto';
import { ParticipationSummaryQueryService } from '../participation-summary-query.service';
import { LoginScoped } from '../../../common/decorators/route-authz.decorator';

@ApiTags('Mobile - My Attendance')
@ApiBearerAuth()
@Controller('app/v1/my')
export class AppMyParticipationSummaryController {
  constructor(private readonly query: ParticipationSummaryQueryService) {}

  @Get('participation-summary')
  @LoginScoped({
    admission: 'app-member',
    require: 'all',
    scopes: ['self'],
    engine: 'authz-scoped',
  })
  @ApiOperation({
    summary: '我的参与累计（正式时长、已入账活动数、记录数及贡献净额） [auth]',
  })
  @ApiWrappedOkResponse(AppMyParticipationSummaryDto)
  @ApiBizErrorResponse(BizCode.UNAUTHORIZED, BizCode.FORBIDDEN)
  participationSummary(
    @CurrentUser() currentUser: CurrentUserPayload,
  ): Promise<AppMyParticipationSummaryDto> {
    return this.query.forCurrentMember(currentUser);
  }
}
