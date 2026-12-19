import { splitSpanByBeijingDay } from '../../common/datetime/date-only.util';

// V6 限额只在入账、冲回补记时使用。单位为百分之一分。无分类上限的项目仍受全日总限额约束。
export const V6_DAILY_LIMITS = {
  rear: 100,
  teacher: 150,
  staff: 100,
  trainee: 100,
  exchange: 100,
  drill: 100,
} as const;
export type V6Limit = keyof typeof V6_DAILY_LIMITS;

type Basis = 'day' | 'rear' | 'once';
type Scope = { basis: Basis; limit: V6Limit | null };

// 只认已登记的活动类型与实际考勤角色。不从标题、岗位名或定位开关推断。
// 分值由后台的有效配置提供。未匹配的类型继续按原配置处理，不能把缺规则当成零分。
export function v6Scope(type: string, role: string, flatRate: boolean): Scope | undefined {
  // 两端的活动类型列表均允许直接选择一级类型。合算和限额相同，
  // 分值仍须命中所选类型和岗位的规则，不借用下级规则作为默认。
  switch (type) {
    case 'rescue':
    case 'rescue_mission':
    case 'disaster_relief':
    case 'assistance':
      return role === 'back_command'
        ? { basis: 'rear', limit: 'rear' }
        : { basis: 'day', limit: null };
    case 'training':
    case 'team_training':
    case 'external_course':
    case 'no_contribution_training':
      return {
        basis: 'day',
        limit:
          role === 'instructor' || role === 'coach'
            ? 'teacher'
            : role === 'member'
              ? 'trainee'
              : 'staff',
      };
    case 'exchange':
    case 'competition_exchange':
    case 'key_meeting':
      return { basis: 'day', limit: 'exchange' };
    case 'joint_drill':
    case 'external_joint_drill':
    case 'internal_multi_dept_drill':
      return { basis: 'day', limit: 'drill' };
    case 'duty_rotation':
    case 'futian_ustation':
    case 'wutongshan_duty':
    case 'icc_duty':
    case 'helicopter_duty':
    case 'department_duty':
      // 轮值按次的岗位配固定分，按日的岗位配时长档线。同一个类型可分别配两种岗位。
      return { basis: flatRate ? 'once' : 'day', limit: null };
    case 'support':
    case 'outreach':
    case 'logistics':
    case 'other':
    case 'assembled_no_action':
    case 'event_support':
    case 'team_activity_support':
    case 'external_lecture':
    case 'external_promotion_federation':
    case 'external_training':
    case 'external_promotion_department':
    case 'daily_supplies':
    case 'event_support_supplies':
    case 'rescue_relief_supplies':
    case 'interview':
    case 'general_meeting':
    case 'psychological_assessment':
    case 'department_team_building':
    case 'transportation':
    case 'special_social_service':
      return { basis: 'day', limit: null };
  }
}

export type V6Participation = {
  memberId: string;
  identityId: string;
  spans: readonly { startAt: Date; endAt: Date }[];
};

export type V6Breakdown = {
  limit: V6Limit | null;
  role: string;
  basis: Basis;
  days: { date: number; milliseconds: number; hundredths: number }[];
};

type Source = {
  participation: V6Participation;
  role: string;
  scope: Scope;
  suggest: (hours: number) => number;
};
type Slice = {
  source: Source;
  start: number;
  end: number;
  day: V6Breakdown['days'][number];
};

const HOUR = 3_600_000;

// 调用者一批只传同一活动。每人每天保留各场次的事实；建议分挂在首个有效
// 场次，其余场次当日的建议为 0。人工作出的逐场认定不会调用此函数重算。
export function suggestV6(sources: readonly Source[]): Map<string, V6Breakdown> {
  const results = new Map<string, V6Breakdown>();
  const members = new Map<string, Map<number, Slice[]>>();
  for (const source of sources) {
    const { identityId, memberId, spans } = source.participation;
    const memberDays = members.get(memberId) ?? new Map<number, Slice[]>();
    members.set(memberId, memberDays);
    const ownDays = new Map<number, V6Breakdown['days'][number]>();
    for (const span of spans) {
      for (const slice of splitSpanByBeijingDay(span.startAt, span.endAt)) {
        const date = slice.ledgerDate.getTime();
        const day = ownDays.get(date) ?? { date, milliseconds: 0, hundredths: 0 };
        day.milliseconds += slice.milliseconds;
        ownDays.set(date, day);
        const rows = memberDays.get(date) ?? [];
        rows.push({ source, day, start: slice.startAt.getTime(), end: slice.endAt.getTime() });
        memberDays.set(date, rows);
      }
    }
    results.set(identityId, {
      ...source.scope,
      role: source.role,
      days: [...ownDays.values()].sort((a, b) => a.date - b.date),
    });
  }

  for (const byDate of members.values()) {
    let rearMs = 0;
    let rearUnits = 0;
    let paidOnce = false;
    for (const date of [...byDate.keys()].sort((a, b) => a - b)) {
      const rows = byDate.get(date)!;
      rows.sort(
        (a, b) =>
          a.start - b.start ||
          a.source.participation.identityId.localeCompare(b.source.participation.identityId),
      );
      const { source, day } = rows[0];
      let covered = 0;
      let last = rows[0].start;
      for (const row of rows) {
        covered += Math.max(0, row.end - Math.max(row.start, last));
        last = Math.max(last, row.end);
      }
      if (source.scope.basis === 'rear') {
        // 后方累计到行动结束。第一次不足六小时仍有一档，之后每满六小时再增一档。
        rearMs += covered;
        const units = Math.max(1, Math.floor(rearMs / (6 * HOUR)));
        day.hundredths = (units - rearUnits) * Math.round(source.suggest(0) * 100);
        rearUnits = units;
      } else if (source.scope.basis === 'once') {
        if (!paidOnce) day.hundredths = Math.round(source.suggest(covered / HOUR) * 100);
        paidOnce = true;
      } else {
        day.hundredths = Math.round(source.suggest(covered / HOUR) * 100);
      }
    }
  }
  return results;
}
