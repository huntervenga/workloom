import { Temporal } from 'temporal-polyfill';
import type { LeavePolicyVersionDto, LeaveRequestDto, LeaveSettingsDto } from '@workloom/contracts';

export const MICRODAYS = 1_000_000;
export function daysText(microdays: number, locale = 'en'): string {
  return new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(microdays / MICRODAYS);
}
export function hoursText(minutes: number, locale = 'en'): string {
  return new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(minutes / 60);
}
export function monthRange(date: string): { startDate: string; endDate: string } {
  const start = Temporal.PlainDate.from(date).with({ day: 1 });
  return { startDate: start.toString(), endDate: start.with({ day: start.daysInMonth }).toString() };
}
export function rangeDates(startDate: string, endDate: string): string[] {
  const end = Temporal.PlainDate.from(endDate); const days: string[] = [];
  for (let date = Temporal.PlainDate.from(startDate); Temporal.PlainDate.compare(date, end) <= 0 && days.length < 366; date = date.add({ days: 1 })) days.push(date.toString());
  return days;
}
export function policyForYear(settings: LeaveSettingsDto, year: number): LeavePolicyVersionDto | undefined {
  return [...settings.policyVersions].filter(version => version.effectiveYear <= year).sort((a, b) => b.effectiveYear - a.effectiveYear)[0];
}
export function futureDate(today: string): string { return Temporal.PlainDate.from(today).add({ days: 1 }).toString(); }

/** Fallbacks when the leave type behind an unavailable day is unknown (for example, another person's request is not visible). */
export const ABSENCE_FALLBACK_COLOR = '#e11d48';
export const HOLIDAY_FALLBACK_COLOR = '#f97316';
/** Leave type id → its configured color; the latest policy version wins. */
function leaveTypeColors(settings: LeaveSettingsDto): Map<string, string> {
  const typeColor = new Map<string, string>();
  for (const version of [...settings.policyVersions].sort((a, b) => a.effectiveYear - b.effectiveYear)) for (const type of version.types) typeColor.set(type.id, type.color);
  return typeColor;
}
/** `membershipId:date` → configured leave-type color of the approved request covering that day; the latest policy version wins. */
export function leaveColorByDay(requests: readonly LeaveRequestDto[], settings: LeaveSettingsDto | null | undefined): Map<string, string> {
  const colors = new Map<string, string>();
  if (!settings) return colors;
  const typeColor = leaveTypeColors(settings);
  for (const request of requests) {
    const color = request.status === 'approved' ? typeColor.get(request.typeId) : undefined;
    if (color) for (const day of request.chargedDays) colors.set(`${request.membershipId}:${day.date}`, color);
  }
  return colors;
}
/**
 * `membershipId:date` → leave-type color of a pending request, for every date of the request inside
 * the shown range. Pending requests have no charged days yet (they are snapshotted at approval), so the
 * calendar decides which of these dates are working days.
 */
export function pendingLeaveColorByDay(requests: readonly LeaveRequestDto[], settings: LeaveSettingsDto | null | undefined, startDate: string, endDate: string): Map<string, string> {
  const colors = new Map<string, string>();
  const typeColor = settings ? leaveTypeColors(settings) : new Map<string, string>();
  for (const request of requests) {
    if (request.status !== 'pending' || request.endDate < startDate || request.startDate > endDate) continue;
    const color = typeColor.get(request.typeId) ?? ABSENCE_FALLBACK_COLOR;
    for (const date of rangeDates(request.startDate < startDate ? startDate : request.startDate, request.endDate > endDate ? endDate : request.endDate)) colors.set(`${request.membershipId}:${date}`, color);
  }
  return colors;
}
