import { createHash } from 'crypto';
import * as ical from 'node-ical';

// Turns the text of an iCal/ICS feed into plain event rows for LocalEvent.
// Pure on purpose (no database, no network) so it can be tested with sample feeds.

export interface FeedEvent {
  externalId: string;
  title: string;
  description: string | null;
  location: string | null;
  allDay: boolean;
  startAt: Date;
  endAt: Date;
}

export interface ParsedFeed {
  name: string | null;
  events: FeedEvent[];
  // Occurrences left out because a single series or the whole feed hit a cap.
  dropped: number;
}

export const PAST_DAYS = 60;
export const FUTURE_DAYS = 400;
const MAX_PER_SERIES = 800;
const MAX_TOTAL = 6000;
const DAY = 24 * 60 * 60 * 1000;

// node-ical hands back either a string or { params, val } when the property carried
// parameters such as LANGUAGE=en.
function str(v: unknown): string | null {
  if (v == null) return null;
  if (typeof v === 'string') return v;
  if (typeof v === 'object' && 'val' in (v as object)) return str((v as { val: unknown }).val);
  return null;
}

// An all-day date has no zone. node-ical builds it at local midnight of whatever zone
// this process runs in, so read it back in that same zone, then pin it to UTC midnight.
function dayStart(d: Date): Date {
  return new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
}

function clip(s: string | null, n: number): string | null {
  if (!s) return null;
  const t = s.trim();
  return t ? t.slice(0, n) : null;
}

export function looksLikeIcs(text: string): boolean {
  return /^\s*BEGIN:VCALENDAR/i.test(text);
}

export function feedName(text: string): string | null {
  const m = /^X-WR-CALNAME(?:;[^:\r\n]*)?:(.+)$/im.exec(text);
  return m ? clip(m[1].replace(/\\,/g, ',').replace(/\\;/g, ';'), 150) : null;
}

export function parseFeed(text: string, now: Date): ParsedFeed {
  const data = ical.sync.parseICS(text);
  const from = new Date(now.getTime() - PAST_DAYS * DAY);
  const to = new Date(now.getTime() + FUTURE_DAYS * DAY);
  const out: FeedEvent[] = [];
  const seen = new Set<string>();
  let dropped = 0;

  for (const key of Object.keys(data)) {
    const ev = data[key];
    if (!ev || ev.type !== 'VEVENT' || !ev.start) continue;
    // Edits to one occurrence of a series are folded into the series by node-ical.
    if (String((ev as { status?: unknown }).status ?? '').toUpperCase() === 'CANCELLED') continue;

    const uid = str((ev as { uid?: unknown }).uid) ?? key;
    const uidKey = createHash('sha1').update(uid).digest('hex').slice(0, 16);
    const title = clip(str(ev.summary), 191) ?? '(no title)';
    const description = clip(str(ev.description), 4000);
    const location = clip(str(ev.location), 191);

    let occ: Array<{ start: Date; end: Date | null | undefined; isFullDay: boolean }>;
    try {
      occ = ical.expandRecurringEvent(ev, {
        from,
        to,
        includeOverrides: true,
        excludeExdates: true,
        expandOngoing: true,
      }) as typeof occ;
    } catch {
      // One malformed rule should not lose the whole feed.
      dropped++;
      continue;
    }
    if (occ.length > MAX_PER_SERIES) {
      dropped += occ.length - MAX_PER_SERIES;
      occ = occ.slice(0, MAX_PER_SERIES);
    }
    for (const o of occ) {
      if (out.length >= MAX_TOTAL) {
        dropped++;
        continue;
      }
      if (!(o.start instanceof Date) || Number.isNaN(o.start.getTime())) continue;
      let startAt: Date;
      let endAt: Date;
      if (o.isFullDay) {
        startAt = dayStart(o.start);
        endAt = o.end instanceof Date && !Number.isNaN(o.end.getTime()) ? dayStart(o.end) : new Date(startAt.getTime() + DAY);
        if (endAt <= startAt) endAt = new Date(startAt.getTime() + DAY);
      } else {
        startAt = o.start;
        endAt = o.end instanceof Date && !Number.isNaN(o.end.getTime()) ? o.end : startAt;
        if (endAt < startAt) endAt = startAt;
      }
      const externalId = `${uidKey}|${startAt.toISOString()}`;
      if (seen.has(externalId)) continue;
      seen.add(externalId);
      out.push({ externalId, title, description, location, allDay: o.isFullDay, startAt, endAt });
    }
  }
  return { name: feedName(text), events: out, dropped };
}
