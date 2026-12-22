// Shared bilingual (JA/EN) email templates for reservation emails.
// Pure TypeScript with no Deno or Node APIs, so it can also be rendered locally for previews.

export type EmailKind = 'confirmation' | 'reminder48' | 'courseDeadline';

export interface EmailReservation {
  name: string;
  date: string;          // YYYY-MM-DD (JST)
  arrival_time: string;  // HH:MM (JST)
  party_size: number;
  course_menu: 'casual' | 'premium' | null;
  course_guest_count: number | null;
}

export const COURSE_PRICES = { casual: 8000, premium: 12000 } as const;
export const COURSE_FREE_CANCEL_HOURS = 72;
export const NO_SHOW_FEE_PER_PERSON = 3000;

const COURSE_NAMES = {
  casual: { ja: 'カジュアル和食コース', en: 'Casual Japanese Course' },
  premium: { ja: 'プレミアム北海道コース', en: 'Premium Hokkaido Course' },
} as const;

/** Reservation start as an absolute instant (date and time are JST). */
export function startAt(date: string, arrivalTime: string): Date {
  return new Date(`${date}T${arrivalTime.slice(0, 5)}:00+09:00`);
}

export interface CourseInfo {
  nameJa: string;
  nameEn: string;
  unitPrice: number;
  guests: number;
  total: number;
  freeCancelUntil: Date;
}

export function courseInfo(r: EmailReservation): CourseInfo | null {
  if (!r.course_menu) return null;
  const unitPrice = COURSE_PRICES[r.course_menu];
  const guests = r.course_guest_count ?? r.party_size;
  return {
    nameJa: COURSE_NAMES[r.course_menu].ja,
    nameEn: COURSE_NAMES[r.course_menu].en,
    unitPrice,
    guests,
    total: unitPrice * guests,
    freeCancelUntil: new Date(startAt(r.date, r.arrival_time).getTime() - COURSE_FREE_CANCEL_HOURS * 3600_000),
  };
}

// ── Formatting ────────────────────────────────────────────────────────────────

const yen = (n: number) => `¥${n.toLocaleString('en-US')}`;

const JA_DOW = ['日', '月', '火', '水', '木', '金', '土'];
const EN_DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const EN_MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** Parts of an instant in JST. */
function jst(d: Date) {
  const t = new Date(d.getTime() + 9 * 3600_000);
  return {
    y: t.getUTCFullYear(), m: t.getUTCMonth(), d: t.getUTCDate(), dow: t.getUTCDay(),
    hh: String(t.getUTCHours()).padStart(2, '0'), mm: String(t.getUTCMinutes()).padStart(2, '0'),
  };
}
const fmtJa = (d: Date) => { const p = jst(d); return `${p.m + 1}月${p.d}日（${JA_DOW[p.dow]}）${p.hh}:${p.mm}`; };
const fmtEn = (d: Date) => { const p = jst(d); return `${EN_DOW[p.dow]} ${p.d} ${EN_MON[p.m]} ${p.y}, ${p.hh}:${p.mm} (JST)`; };
const fmtDateJa = (date: string) => { const p = jst(startAt(date, '12:00')); return `${p.y}年${p.m + 1}月${p.d}日（${JA_DOW[p.dow]}）`; };
const fmtDateEn = (date: string) => { const p = jst(startAt(date, '12:00')); return `${EN_DOW[p.dow]} ${p.d} ${EN_MON[p.m]} ${p.y}`; };

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// ── Copy per email kind ───────────────────────────────────────────────────────

export function emailSubject(kind: EmailKind): string {
  switch (kind) {
    case 'confirmation': return '予約確認 / Booking Confirmation — Karabina';
    case 'reminder48': return 'ご予約リマインダー / Reservation Reminder — Karabina';
    case 'courseDeadline': return 'コース無料キャンセル期限のお知らせ / Course cancellation deadline — Karabina';
  }
}

function heading(kind: EmailKind) {
  switch (kind) {
    case 'confirmation': return { ja: '予約確認', en: 'Booking Confirmation' };
    case 'reminder48': return { ja: 'ご予約リマインダー', en: 'Reservation Reminder' };
    case 'courseDeadline': return { ja: 'コース無料キャンセル期限のお知らせ', en: 'Course Cancellation Deadline' };
  }
}

function intro(kind: EmailKind, c: CourseInfo | null) {
  switch (kind) {
    case 'confirmation':
      return {
        ja: 'カラビナへのご予約が確定いたしました。<br>ご来店を心よりお待ちしております。',
        en: 'Your reservation at <strong style="color:#e8d9c0;">Karabina</strong> has been confirmed.<br>We look forward to welcoming you.',
      };
    case 'reminder48':
      return {
        ja: 'ご来店日が近づいてまいりましたので、ご予約内容をお知らせいたします。<br>ご来店を心よりお待ちしております。',
        en: 'This is a friendly reminder of your upcoming reservation at <strong style="color:#e8d9c0;">Karabina</strong>.<br>We look forward to welcoming you.',
      };
    case 'courseDeadline':
      return {
        ja: `ご予約のコースは、<strong style="color:#e8d9c0;">${c ? fmtJa(c.freeCancelUntil) : ''}</strong> まで無料でキャンセルいただけます。<br>食材の仕入れのため、それ以降はコース料金の100%を申し受けます。ご予定に変更がある場合はお早めにご連絡ください。`,
        en: `You can cancel your course reservation free of charge until <strong style="color:#e8d9c0;">${c ? fmtEn(c.freeCancelUntil) : ''}</strong>.<br>After that, 100% of the course price applies because we purchase ingredients in advance. If your plans have changed, please let us know before then.`,
      };
  }
}

// ── HTML building blocks ──────────────────────────────────────────────────────

const C = {
  cream: '#e8d9c0', tan: '#c4a882', faint: 'rgba(255,255,255,0.35)', line: 'rgba(255,255,255,0.1)',
  lineSoft: 'rgba(255,255,255,0.07)', orange: '#e07830',
};

function detailsTable(rows: Array<[string, string]>, upper: boolean): string {
  return `<table width="100%" cellpadding="0" cellspacing="0" style="border-top:1px solid ${C.line};margin-bottom:24px;">
    ${rows.map(([k, v], i) => {
      const border = i < rows.length - 1 ? `border-bottom:1px solid ${C.lineSoft};` : '';
      return `<tr>
        <td style="padding:12px 0;${border}color:${C.tan};font-size:12px;letter-spacing:2px;${upper ? 'text-transform:uppercase;' : ''}">${k}</td>
        <td style="padding:12px 0;${border}color:${C.cream};font-size:15px;text-align:right;">${v}</td>
      </tr>`;
    }).join('')}
  </table>`;
}

function courseBlock(c: CourseInfo, lang: 'ja' | 'en', now: number): string {
  // The 48h reminder always arrives after the 72h deadline, so the wording must not suggest it's still free.
  const deadlinePassed = now >= c.freeCancelUntil.getTime();
  const title = lang === 'ja' ? 'ご予約のコース' : 'Your course';
  const name = lang === 'ja' ? c.nameJa : c.nameEn;
  const calc = lang === 'ja'
    ? `${yen(c.unitPrice)} × ${c.guests}名 = <strong>${yen(c.total)}</strong>`
    : `${yen(c.unitPrice)} × ${c.guests} ${c.guests === 1 ? 'guest' : 'guests'} = <strong>${yen(c.total)}</strong>`;
  const policy = deadlinePassed
    ? (lang === 'ja'
      ? `無料キャンセル期限（<strong>${fmtJa(c.freeCancelUntil)}</strong>）を過ぎております。キャンセル、またはご来店がない場合は、コース料金の100%（${yen(c.total)}）を申し受けます。`
      : `The free cancellation period ended on <strong>${fmtEn(c.freeCancelUntil)}</strong>. Cancellations or no-shows are now charged 100% of the course price (${yen(c.total)}).`)
    : (lang === 'ja'
      ? `<strong>${fmtJa(c.freeCancelUntil)}</strong>（ご予約時間の72時間前）まで無料でキャンセルいただけます。それ以降のキャンセル、またはご来店がない場合は、コース料金の100%（${yen(c.total)}）を申し受けます。`
      : `Free cancellation until <strong>${fmtEn(c.freeCancelUntil)}</strong> (72 hours before your reservation). Cancellations after that, or no-shows, are charged 100% of the course price (${yen(c.total)}).`);
  return `<div style="background:rgba(224,120,48,0.12);border:1px solid rgba(224,120,48,0.45);border-radius:12px;padding:20px 22px;margin:0 0 24px;">
    <p style="color:${C.orange};font-size:11px;letter-spacing:2px;text-transform:uppercase;margin:0 0 8px;">${title}</p>
    <p style="color:${C.cream};font-size:17px;margin:0 0 6px;">${name}</p>
    <p style="color:${C.cream};font-size:14px;margin:0 0 14px;">${calc}</p>
    <p style="color:${C.tan};font-size:12px;line-height:1.7;margin:0;">${policy}</p>
  </div>`;
}

function standardPolicy(lang: 'ja' | 'en'): string {
  const text = lang === 'ja'
    ? `※ 24時間前までにキャンセルのご連絡がない場合、またはご来店がない場合には、お一人様につき${yen(NO_SHOW_FEE_PER_PERSON)}のキャンセル料を申し受けます。`
    : `A cancellation fee of ${yen(NO_SHOW_FEE_PER_PERSON)} per person will be charged if cancelled without at least 24 hours notice, or in the case of a no-show.`;
  return `<p style="color:${C.faint};font-size:12px;line-height:1.7;margin:0 0 28px;">${text}</p>`;
}

function languageSection(lang: 'ja' | 'en', kind: EmailKind, r: EmailReservation, c: CourseInfo | null, now: number): string {
  const isJa = lang === 'ja';
  const greet = isJa ? `${esc(r.name)} 様` : `Hi ${esc(r.name)},`;
  const intr = intro(kind, c)[lang];
  const rows: Array<[string, string]> = isJa
    ? [['日付', fmtDateJa(r.date)], ['時間', esc(r.arrival_time)], ['人数', `${r.party_size}名`]]
    : [['Date', fmtDateEn(r.date)], ['Time', esc(r.arrival_time)], ['Guests', String(r.party_size)]];
  if (c) rows.push(isJa ? ['コース', c.nameJa] : ['Course', c.nameEn]);
  return `<tr><td style="padding:0 48px 0;">
    <p style="color:${C.cream};font-size:11px;letter-spacing:3px;text-transform:uppercase;margin:0 0 16px;border-top:1px solid ${C.line};padding-top:28px;">${isJa ? '日本語' : 'English'}</p>
    <p style="color:${C.cream};font-size:15px;margin:0 0 10px;">${greet}</p>
    <p style="color:${C.tan};font-size:14px;line-height:1.8;margin:0 0 24px;">${intr}</p>
    ${detailsTable(rows, !isJa)}
    ${c ? courseBlock(c, lang, now) : standardPolicy(lang)}
  </td></tr>`;
}

/** Full HTML email for a reservation. `now` decides whether the course deadline is shown as upcoming or passed. */
export function renderEmail(kind: EmailKind, r: EmailReservation, cancelUrl: string, now: number = Date.now()): string {
  const c = courseInfo(r);
  const h = heading(kind);
  return `<!DOCTYPE html>
<html lang="ja">
<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background:#f5f0e8;font-family:Georgia,serif;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background:#f5f0e8;padding:40px 0;">
    <tr><td align="center">
      <table width="600" cellpadding="0" cellspacing="0" style="background:#3d2b1f;border-radius:16px;overflow:hidden;max-width:90vw;">
        <tr><td style="padding:40px 48px 32px;">
          <p style="color:${C.cream};font-size:13px;letter-spacing:4px;text-transform:uppercase;margin:0 0 20px;">Karabina &middot; Annupuri</p>
          <h1 style="color:${C.cream};font-size:26px;font-weight:normal;margin:0 0 4px;">${h.ja}</h1>
          <h2 style="color:${C.tan};font-size:16px;font-weight:normal;margin:0;">${h.en}</h2>
        </td></tr>
        ${languageSection('ja', kind, r, c, now)}
        ${languageSection('en', kind, r, c, now)}
        <tr><td style="padding:0 48px 32px;">
          <div style="background:rgba(255,255,255,0.05);border:1px solid ${C.line};border-radius:12px;padding:24px;">
            <p style="color:${C.tan};font-size:12px;letter-spacing:1px;margin:0 0 4px;">ご予約のキャンセルはこちら</p>
            <p style="color:${C.tan};font-size:12px;letter-spacing:1px;margin:0 0 16px;">To cancel your reservation:</p>
            <a href="${esc(cancelUrl)}" style="display:inline-block;background:${C.orange};color:#fff;text-decoration:none;padding:12px 28px;border-radius:100px;font-size:13px;letter-spacing:2px;text-transform:uppercase;">キャンセル / Cancel</a>
          </div>
        </td></tr>
        <tr><td style="padding:24px 48px 40px;border-top:1px solid ${C.lineSoft};">
          <p style="color:rgba(255,255,255,0.3);font-size:12px;margin:0 0 4px;">Karabina &middot; Annupuri, Hokkaido &middot; 0136-50-2850</p>
          <p style="color:rgba(255,255,255,0.3);font-size:12px;margin:0;">北海道ニセコ・アンヌプリ &middot; 唐火七</p>
        </td></tr>
      </table>
    </td></tr>
  </table>
</body>
</html>`;
}
