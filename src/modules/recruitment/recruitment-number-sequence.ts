import { Prisma } from '@prisma/client';
import { BizCode } from '../../common/exceptions/biz-code.constant';
import { BizException } from '../../common/exceptions/biz.exception';
import { formatMemberNo, MEMBER_NO_MAX_SEQ } from './recruitment.constants';

type SequenceReader = Pick<Prisma.TransactionClient, '$queryRaw'>;

export async function memberNoHighWater(
  client: SequenceReader,
  year: number,
  cycleSequence: number,
): Promise<number> {
  const pattern = `^${formatMemberNo(year, 0).slice(0, 2)}[0-9]{3}$`;
  const [row] = await client.$queryRaw<{ sequence: number }[]>(Prisma.sql`
    SELECT COALESCE(MAX(RIGHT("memberNo", 3)::integer), 0) AS sequence
    FROM "MemberNoReservation"
    WHERE "memberNo" ~ ${pattern}
  `);
  return Math.max(cycleSequence, row.sequence);
}

export async function allocateMemberNoRange(
  tx: Prisma.TransactionClient,
  cycle: { id: string; year: number },
  count: number,
): Promise<number> {
  // Every cycle sharing a YY prefix uses one lock. The burned-number table also
  // covers already issued numbers whose original member or cycle is gone.
  await tx.$executeRaw(Prisma.sql`
    SELECT pg_advisory_xact_lock(hashtext('recruitment:member-no'), ${cycle.year % 100}::integer)
  `);
  const currentCycle = await tx.recruitmentCycle.findFirst({
    where: { id: cycle.id, year: cycle.year, deletedAt: null },
    select: { memberNoSeq: true },
  });
  if (!currentCycle) throw new BizException(BizCode.RECRUITMENT_CYCLE_NOT_FOUND);
  const start = await memberNoHighWater(tx, cycle.year, currentCycle.memberNoSeq);
  if (start + count > MEMBER_NO_MAX_SEQ) {
    throw new BizException(BizCode.RECRUITMENT_MEMBER_NO_EXHAUSTED);
  }
  await tx.recruitmentCycle.update({
    where: { id: cycle.id },
    data: { memberNoSeq: start + count },
  });
  return start;
}
