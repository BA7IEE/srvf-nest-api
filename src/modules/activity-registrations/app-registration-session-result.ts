import type { Prisma } from '@prisma/client';
import type { AppMyRegistrationSessionResultDto } from './dto/app/app-my-registration.dto';

export const appRegistrationSessionStatusCodes = [
  'pass',
  'attended',
  'settled',
  'waitlisted',
  'not_selected',
  'rejected',
  'waitlist_expired',
];

export const appRegistrationSessionSelect = {
  sessionId: true,
  currentStatusCode: true,
  session: { select: { name: true, deletedAt: true } },
  position: { select: { name: true, deletedAt: true } },
} as const satisfies Prisma.ActivityParticipationIdentitySelect;

type AppRegistrationSession = Prisma.ActivityParticipationIdentityGetPayload<{
  select: typeof appRegistrationSessionSelect;
}>;

export function toAppRegistrationSessionResult({
  sessionId,
  currentStatusCode,
  session,
  position,
}: AppRegistrationSession): AppMyRegistrationSessionResultDto {
  let statusCode: AppMyRegistrationSessionResultDto['statusCode'];
  switch (currentStatusCode) {
    case 'pass':
    case 'attended':
    case 'settled':
      statusCode = 'allocated';
      break;
    case 'waitlisted':
      statusCode = 'waitlisted';
      break;
    default:
      statusCode = 'unallocated';
  }
  return {
    sessionId,
    sessionName: session.name,
    statusCode,
    positionName: statusCode === 'allocated' && position?.deletedAt === null ? position.name : null,
  };
}
