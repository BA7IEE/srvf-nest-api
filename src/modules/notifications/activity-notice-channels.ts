import type { Prisma } from '@prisma/client';
import { NOTIFICATION_CHANNEL_IN_APP, NOTIFICATION_CHANNEL_WECOM } from './notification.constants';

export type ActivityNoticeChannels =
  | [typeof NOTIFICATION_CHANNEL_IN_APP]
  | [typeof NOTIFICATION_CHANNEL_IN_APP, typeof NOTIFICATION_CHANNEL_WECOM];

export function wecomMessageReady(
  settings: {
    enabled: boolean;
    messageEnabled: boolean;
    corpId: string | null;
  } | null,
): boolean {
  return (
    settings !== null &&
    settings.enabled &&
    settings.messageEnabled &&
    settings.corpId !== null &&
    settings.corpId !== ''
  );
}

// 业务事件发生时固定渠道。未开启时只入站内，之后开启也不会补发。
// 同一批只读一次，既不接触凭据也不调用外部服务。工作器发出前仍须复核开关、身份和可见性。
export async function activityNoticeChannels(
  tx: Prisma.TransactionClient,
): Promise<ActivityNoticeChannels> {
  const settings = await tx.wecomSettings.findFirst({
    select: { enabled: true, messageEnabled: true, corpId: true },
  });
  return wecomMessageReady(settings)
    ? [NOTIFICATION_CHANNEL_IN_APP, NOTIFICATION_CHANNEL_WECOM]
    : [NOTIFICATION_CHANNEL_IN_APP];
}
