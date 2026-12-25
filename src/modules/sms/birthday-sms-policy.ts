import { beijingDateOnly } from '../../common/datetime/date-only.util';

type BirthdaySettings = { enabled: boolean; templateIdBirthday: string | null };

export function birthdaySmsSkipReason(settings: BirthdaySettings | null) {
  if (!settings) return 'settings-missing';
  if (!settings.enabled) return 'channel-disabled';
  if (!settings.templateIdBirthday?.trim()) return 'template-missing';
  return null;
}

export function birthdayDateKey(now: Date = new Date()): string {
  return beijingDateOnly(now).toISOString().slice(0, 10);
}
