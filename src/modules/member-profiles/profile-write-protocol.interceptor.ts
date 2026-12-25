import {
  type CallHandler,
  type ExecutionContext,
  Injectable,
  type NestInterceptor,
} from '@nestjs/common';
import { BizCode } from '../../common/exceptions/biz-code.constant';
import { BizException } from '../../common/exceptions/biz.exception';
import { PROFILE_WRITE_PROTOCOL } from './dto/create-member-profile.dto';

// 仅挂在两条档案写路由。旧表单可能还带过时字段或空串，在常规 DTO 校验之前先提示刷新。
// 不推断表单内容，不授予权限。身份与权限仍由 Guard 和 Service 核实。
@Injectable()
export class ProfileWriteProtocolInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler) {
    const { body } = context.switchToHttp().getRequest<{ body?: { writeProtocol?: unknown } }>();
    if (body?.writeProtocol !== PROFILE_WRITE_PROTOCOL) {
      throw new BizException(BizCode.MEMBER_PROFILE_WRITE_PROTOCOL_REQUIRED);
    }
    return next.handle();
  }
}
