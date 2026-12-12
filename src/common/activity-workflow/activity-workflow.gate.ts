import { Inject, Injectable } from '@nestjs/common';

import appConfig from '../../config/app.config';
import type { AppConfig } from '../../config/app.config';
import { BizCode } from '../exceptions/biz-code.constant';
import { BizException } from '../exceptions/biz.exception';

/** 场次考勤与结算仅走当前写链。维护或关闭时拒绝写入，读取仍使用账本。 */
@Injectable()
export class ActivityWorkflowGate {
  constructor(@Inject(appConfig.KEY) private readonly config: AppConfig) {}

  isV11Enabled(): boolean {
    return this.config.activityV11Workflow.enabled;
  }

  isReadonlyMaintenance(): boolean {
    return this.config.activityV11Workflow.readonlyMaintenance;
  }

  private assertNotReadonlyMaintenance(): void {
    if (this.isReadonlyMaintenance()) {
      throw new BizException(BizCode.ACTIVITY_WORKFLOW_READONLY_MAINTENANCE);
    }
  }

  assertV11WriteAllowed(): void {
    this.assertNotReadonlyMaintenance();
    if (!this.isV11Enabled()) {
      throw new BizException(BizCode.ACTIVITY_V11_WORKFLOW_NOT_ENABLED);
    }
  }

  /** Committed ledger entries remain readable with writes disabled. */
  participationReadSource(): 'committed-ledger' {
    return 'committed-ledger';
  }
}
