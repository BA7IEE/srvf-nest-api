import { BizCode } from '../../common/exceptions/biz-code.constant';
import { BizException } from '../../common/exceptions/biz.exception';
import { AppManagedActivitiesService } from './app-managed-activities.service';

// 关闭工作流只能返回对应的建草稿错误，不能指向已退役的考勤声明。

describe('App 管理面建草稿 —— 责任制工作流开关关闭时的错误码', () => {
  function serviceWith(enabled: boolean): AppManagedActivitiesService {
    // 只喂 config:开关判定在方法第一行,走不到其它依赖。
    return new AppManagedActivitiesService(
      undefined as never, // prisma
      undefined as never, // authz
      undefined as never, // activities
      undefined as never, // positions
      undefined as never, // drafts
      undefined as never, // reviews
      undefined as never, // responsibilities
      undefined as never, // workflowQuery
      { activityResponsibilityWorkflow: { enabled } } as never,
    );
  }

  it('开关关闭 ⇒ 恰好抛 ACTIVITY_RESPONSIBILITY_WORKFLOW_NOT_ENABLED(20036 / 503)', async () => {
    const service = serviceWith(false);
    const error = await service
      .create({} as never, { memberId: 'member-1' } as never, {} as never)
      .then(
        () => null,
        (thrown: unknown) => thrown,
      );

    expect(error).toBeInstanceOf(BizException);
    // 整包比对:码、文案、httpStatus 一起钉住 —— 换成任何别的码都红。
    expect((error as BizException).biz).toEqual(
      BizCode.ACTIVITY_RESPONSIBILITY_WORKFLOW_NOT_ENABLED,
    );
    expect((error as BizException).biz.code).toBe(20036);
  });

  it('不得复用旧考勤声明错误 20039', async () => {
    const service = serviceWith(false);
    const error = await service
      .create({} as never, { memberId: 'member-1' } as never, {} as never)
      .then(
        () => null,
        (thrown: unknown) => thrown,
      );

    expect((error as BizException).biz.code).toBe(20036);
    expect((error as BizException).biz.code).not.toBe(20039);
  });

  it('开关打开 ⇒ 不再被这道闸挡住(证明上面两条不是「怎么调都抛 20036」)', async () => {
    const service = serviceWith(true);
    const error = await service
      .create({} as never, { memberId: 'member-1' } as never, {} as never)
      .then(
        () => null,
        (thrown: unknown) => thrown,
      );

    // 开关打开后会继续往下走并因缺依赖而失败 —— 关键是**不是**这枚开关码。
    const code = error instanceof BizException ? error.biz.code : null;
    expect(code).not.toBe(BizCode.ACTIVITY_RESPONSIBILITY_WORKFLOW_NOT_ENABLED.code);
  });
});
