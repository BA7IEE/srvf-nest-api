// 存稿和变更只校验活动时间范围。初次发布另按办理时点判断是否已截止。
export function registrationDeadlineFits(deadline: Date | null, endAt: Date): boolean {
  return deadline === null || deadline.getTime() <= endAt.getTime();
}
