import { useEffect, useMemo, useState } from 'react';
import { addDays, format, isSameDay, parseISO, startOfDay, subDays } from 'date-fns';
import { ja } from 'date-fns/locale';
import { ChevronDown, ChevronLeft, ChevronRight } from 'lucide-react';
import { cn } from '../lib/utils';
import { useIsMobile } from '../hooks/useIsMobile';
import { supabase } from '../lib/supabase';
import {
  COURSE_CAP,
  summariseWeek,
  type DaySummary,
  type WeekReservation,
} from '../lib/weekSummary';

const COLUMNS = 'id, date, cycle, party_size, name, notes, course_menu, course_guest_count';
const ROW_GRID = 'grid grid-cols-[7rem_4rem_3rem_3rem_minmax(8rem,1fr)_4rem_4rem_4.5rem_1.5rem] items-center gap-3';

interface Props {
  closedDates: string[];
  comfortSeats: number; // per seating
  onOpenDate: (date: string) => void;
}

function dayLabel(date: string) {
  return format(parseISO(date), 'M/d (E)', { locale: ja });
}

function FullnessBar({ covers, seats }: { covers: number; seats: number }) {
  const percent = seats > 0 ? Math.round((covers / seats) * 100) : 0;
  return (
    <div className="flex items-center gap-2 min-w-0" title={`${covers} / ${seats}席 (${percent}%)`}>
      <div className="h-2 flex-1 rounded-full bg-brown/10 overflow-hidden">
        <div
          className="h-full rounded-full bg-brown"
          style={{ width: `${Math.min(percent, 100)}%` }}
        />
      </div>
      <span className="text-xs font-mono text-brown/60 w-10 text-right shrink-0">{percent}%</span>
    </div>
  );
}

function DayDetail({ day, onOpenDate }: { day: DaySummary; onOpenDate: (date: string) => void }) {
  return (
    <div className="px-4 pb-4 pt-1 space-y-3 border-t border-brown/5 bg-[#f8f5f2]/60">
      <div className="grid gap-2 pt-3 sm:grid-cols-2">
        {([1, 2] as const).map(cycle => {
          const { casual, premium } = day.courses[cycle];
          const total = casual + premium;
          return (
            <p
              key={cycle}
              className={cn(
                'text-sm font-bold',
                total >= COURSE_CAP ? 'text-red-600' : total >= 8 ? 'text-amber-600' : 'text-brown/70',
              )}
            >
              {cycle}部 コース {total}/{COURSE_CAP}名
              <span className="font-normal text-brown/60"> (¥8,000 {casual} · ¥12,000 {premium})</span>
            </p>
          );
        })}
      </div>

      {day.notes.length === 0 ? (
        <p className="text-sm text-brown/40">特記事項はありません</p>
      ) : (
        <ul className="space-y-2">
          {day.notes.map(note => (
            <li key={note.id} className="text-sm bg-white rounded-lg border border-brown/5 px-3 py-2">
              <p className="text-xs font-bold text-brown/50">
                {note.cycle}部 · {note.name} · {note.partySize}名
              </p>
              <p className="whitespace-pre-wrap break-words">{note.text}</p>
            </li>
          ))}
        </ul>
      )}

      <button
        onClick={() => onOpenDate(day.date)}
        className="px-4 py-2 rounded-lg text-sm font-bold bg-brown text-cream hover:shadow-md active:scale-95 transition-all min-h-[44px] md:min-h-0"
      >
        この日の予約帳を開く
      </button>
    </div>
  );
}

export default function WeekOverview({ closedDates, comfortSeats, onOpenDate }: Props) {
  const isMobile = useIsMobile();
  const [weekStart, setWeekStart] = useState(() => startOfDay(new Date()));
  const [rows, setRows] = useState<WeekReservation[] | null>(null);
  const [nextBooked, setNextBooked] = useState<string | null>(null);
  const [hasError, setHasError] = useState(false);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [reloadCount, setReloadCount] = useState(0);

  const startStr = format(weekStart, 'yyyy-MM-dd');
  const endStr = format(addDays(weekStart, 6), 'yyyy-MM-dd');

  useEffect(() => {
    let stale = false;
    setRows(null);
    setNextBooked(null);
    setHasError(false);

    const load = async () => {
      const { data, error } = await supabase
        .from('reservations')
        .select(COLUMNS)
        .gte('date', startStr)
        .lte('date', endStr)
        .neq('status', 'cancelled');
      if (stale) return;
      if (error) { setHasError(true); return; }

      const weekRows = (data ?? []) as WeekReservation[];
      if (weekRows.length === 0) {
        const { data: next } = await supabase
          .from('reservations')
          .select('date')
          .gt('date', endStr)
          .neq('status', 'cancelled')
          .order('date')
          .limit(1);
        if (stale) return;
        setNextBooked(next?.[0]?.date ?? null);
      }
      setRows(weekRows);
    };
    load();

    return () => { stale = true; };
  }, [startStr, endStr, reloadCount]);

  const week = useMemo(
    () => (rows ? summariseWeek(rows, closedDates, weekStart) : null),
    [rows, closedDates, weekStart],
  );

  const nightSeats = comfortSeats * 2;
  const navButton = 'p-1 flex items-center justify-center min-w-[44px] min-h-[44px] md:min-w-8 md:min-h-8 hover:bg-brown/20 rounded-full transition-all active:scale-95';

  return (
    <div className="max-w-5xl w-full mx-auto">
      <div className="flex flex-wrap justify-between items-end gap-2 mb-4 border-b-2 border-brown/10 pb-2">
        <div>
          <h2 className="text-2xl font-bold uppercase tracking-tight">週間</h2>
          <p className="text-xs opacity-60 font-mono font-bold">
            {dayLabel(startStr)} 〜 {dayLabel(endStr)}
          </p>
        </div>
        <div className="flex items-center gap-2">
          {!isSameDay(weekStart, new Date()) && (
            <button
              onClick={() => setWeekStart(startOfDay(new Date()))}
              className="text-xs font-bold text-brown/40 hover:text-brown underline min-h-[44px] md:min-h-0"
            >
              今日へ
            </button>
          )}
          <button
            onClick={() => setReloadCount(c => c + 1)}
            className="text-xs font-bold text-brown/40 hover:text-brown underline min-h-[44px] md:min-h-0"
          >
            更新
          </button>
          <div className="flex items-center bg-cream/50 rounded-full border border-brown/5">
            <button aria-label="前の週" onClick={() => setWeekStart(d => subDays(d, 7))} className={navButton}>
              <ChevronLeft className="w-4 h-4" />
            </button>
            <button aria-label="次の週" onClick={() => setWeekStart(d => addDays(d, 7))} className={navButton}>
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>
        </div>
      </div>

      {hasError ? (
        <div className="text-center py-20">
          <p className="font-bold text-red-600 mb-2">読み込みに失敗しました</p>
          <button
            onClick={() => setReloadCount(c => c + 1)}
            className="text-sm font-bold text-brown/60 hover:text-brown underline min-h-[44px] md:min-h-0"
          >
            再読み込み
          </button>
        </div>
      ) : !week ? (
        <p className="text-center text-brown/30 py-20 font-bold animate-pulse">読込中</p>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-2 mb-4 md:grid-cols-4">
            {[
              ['合計', `${week.covers}名`],
              ['コース ¥8,000', `${week.casual}名`],
              ['コース ¥12,000', `${week.premium}名`],
              ['特記事項', `${week.notes}件`],
            ].map(([label, value]) => (
              <div key={label} className="bg-white rounded-xl shadow-sm border border-brown/5 px-4 py-3">
                <p className="text-xs font-bold text-brown/50">{label}</p>
                <p className="text-2xl font-bold font-mono">{value}</p>
              </div>
            ))}
          </div>

          {week.covers === 0 && (
            <div className="flex flex-wrap items-center justify-between gap-2 mb-4 bg-cream/50 rounded-xl border border-brown/5 px-4 py-3">
              <p className="text-sm font-bold text-brown/70">
                {nextBooked
                  ? `この週の予約はありません。次の予約は ${dayLabel(nextBooked)} です。`
                  : 'この週以降の予約はありません。'}
              </p>
              {nextBooked && (
                <button
                  onClick={() => setWeekStart(parseISO(nextBooked))}
                  className="px-4 py-2 rounded-lg text-sm font-bold bg-brown text-cream hover:shadow-md active:scale-95 transition-all min-h-[44px] md:min-h-0"
                >
                  その週へ移動
                </button>
              )}
            </div>
          )}

          <div className="bg-white rounded-xl shadow-sm border border-brown/5 overflow-hidden">
            {!isMobile && (
              <div className={cn(ROW_GRID, 'px-4 py-2 text-xs font-bold text-brown/50 border-b border-brown/10')}>
                <span>日付</span>
                <span className="text-right">合計</span>
                <span className="text-right">1部</span>
                <span className="text-right">2部</span>
                <span>予約率</span>
                <span className="text-right">¥8,000</span>
                <span className="text-right">¥12,000</span>
                <span className="text-right">特記事項</span>
                <span />
              </div>
            )}

            {week.days.map(day => {
              const isOpen = expanded === day.date;
              const casual = day.courses[1].casual + day.courses[2].casual;
              const premium = day.courses[1].premium + day.courses[2].premium;
              const closedBadge = day.isClosed && (
                <span className="text-[10px] bg-red-500 text-white px-1.5 py-0.5 rounded-full font-bold">定休日</span>
              );
              const chevron = (
                <ChevronDown className={cn('w-4 h-4 text-brown/40 transition-transform shrink-0', isOpen && 'rotate-180')} />
              );

              return (
                <div key={day.date} className="border-b border-brown/5 last:border-b-0">
                  <button
                    aria-expanded={isOpen}
                    onClick={() => setExpanded(isOpen ? null : day.date)}
                    className={cn(
                      'w-full text-left px-4 py-3 min-h-[44px] hover:bg-brown/5 transition-colors',
                      day.isClosed && day.covers === 0 && 'opacity-50',
                    )}
                  >
                    {isMobile ? (
                      <div className="space-y-2">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-bold font-mono flex items-center gap-2">
                            {dayLabel(day.date)} {closedBadge}
                          </span>
                          <span className="flex items-center gap-2 font-bold">
                            {day.covers}名 {chevron}
                          </span>
                        </div>
                        {!(day.isClosed && day.covers === 0) && (
                          <>
                            <FullnessBar covers={day.covers} seats={nightSeats} />
                            <p className="text-xs font-mono text-brown/60">
                              1部 {day.cycleCovers[1]} · 2部 {day.cycleCovers[2]} · ¥8,000 {casual} · ¥12,000 {premium} · 特記事項 {day.notes.length}
                            </p>
                          </>
                        )}
                      </div>
                    ) : (
                      <div className={cn(ROW_GRID, 'text-sm font-mono')}>
                        <span className="font-bold flex items-center gap-1 whitespace-nowrap">
                          {dayLabel(day.date)} {closedBadge}
                        </span>
                        <span className="text-right font-bold">{day.covers}</span>
                        <span className="text-right">{day.cycleCovers[1]}</span>
                        <span className="text-right">{day.cycleCovers[2]}</span>
                        <FullnessBar covers={day.covers} seats={nightSeats} />
                        <span className="text-right">{casual}</span>
                        <span className="text-right">{premium}</span>
                        <span className="text-right">{day.notes.length}</span>
                        {chevron}
                      </div>
                    )}
                  </button>
                  {isOpen && <DayDetail day={day} onOpenDate={onOpenDate} />}
                </div>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}
