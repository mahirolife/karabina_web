import React, { useState, useEffect } from 'react';
import { parseISO } from 'date-fns';
import { motion, AnimatePresence } from 'motion/react';
import { User, Mail, Phone, Users, Calendar, Clock, MessageSquare, Check, AlertCircle, ShieldCheck, UtensilsCrossed } from 'lucide-react';
import { useLanguage } from '../context/LanguageContext';
import { Nav } from '../components/Nav';
import { Footer } from '../components/Footer';
import SquarePaymentForm, { SquarePaymentFormHandle } from '../components/booking/SquarePaymentForm';
import DatePicker from '../components/DatePicker';
import { cn } from '../lib/utils';
import { Link } from 'react-router-dom';
import { supabase } from '../lib/supabase';
import { buildTableGraph, physicalTables } from '../lib/tableGraph';
import { assignCycle } from '../lib/assignTables';
import { fetchBookingSnapshot } from '../lib/bookingSnapshot';
import { startAt, courseInfo, COURSE_FREE_CANCEL_HOURS } from '../../supabase/functions/_shared/reservationEmail';
import type { Reservation, TableGraph, TableAssignment } from '../lib/types';

const SQUARE_APP_ID = (import.meta as any).env.VITE_SQUARE_APPLICATION_ID ?? '';
const SQUARE_LOCATION_ID = (import.meta as any).env.VITE_SQUARE_LOCATION_ID ?? '';
const DEV_MODE = false;

type Step = 'details' | 'summary' | 'success';

function localToday(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

// Same-day online bookings close at this time (Japan time). After it, guests must call.
const SAME_DAY_CUTOFF = '17:30';
const RESTAURANT_PHONE = '0136-50-2850';
const SAME_DAY_CLOSED_MSG = `For reservations for today, please call ${RESTAURANT_PHONE}. / 本日のご予約はお電話にて承ります。${RESTAURANT_PHONE}`;

// Uses Asia/Tokyo explicitly — many guests' devices are set to a foreign timezone.
function isSameDayCutoffPassed(dateStr: string): boolean {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }).formatToParts(new Date()).map(p => [p.type, p.value])
  );
  const jstToday = `${parts.year}-${parts.month}-${parts.day}`;
  const jstNow = `${parts.hour}:${parts.minute}`;
  return dateStr === jstToday && jstNow >= SAME_DAY_CUTOFF;
}

// Course bookings close when the free-cancellation window (72h before the seating, JST) closes.
// Shared with the emails and the cancel page so all three state the same rule.
function isCourseCutoffPassed(dateStr: string, time: string): boolean {
  return startAt(dateStr, time).getTime() - Date.now() <= COURSE_FREE_CANCEL_HOURS * 3600_000;
}

const fmtJst = (d: Date, locale: 'ja-JP' | 'en-GB') =>
  new Intl.DateTimeFormat(locale, {
    timeZone: 'Asia/Tokyo', month: 'short', day: 'numeric', weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).format(d);

const MAX_BOOKING_DATE = (() => {
  const d = new Date();
  d.setMonth(d.getMonth() + 3);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
})();

function firstOpenDate(closedDates: string[] = []): string {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  for (let i = 0; i < 400; i++) {
    const m = d.getMonth();
    const str = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    if (str > MAX_BOOKING_DATE) return '';
    if ((m < 3 || m > 10) && !closedDates.includes(str)) return str;
    d.setDate(d.getDate() + 1);
  }
  return '';
}

const DEFAULT_SLOT_AVAILABILITY = { '18:00': true, '20:00': true, '20:30': true, '21:00': true };
const CYCLE_1_TIMES = ['18:00'] as const;
const CYCLE_2_TIMES = ['20:00', '20:30', '21:00'] as const;
const ALL_SLOTS: Array<{ time: string; cycle: 1 | 2 }> = [
  ...CYCLE_1_TIMES.map(time => ({ time, cycle: 1 as const })),
  ...CYCLE_2_TIMES.map(time => ({ time, cycle: 2 as const })),
];

export default function BookingPage() {
  const { tEn, tJp } = useLanguage();
  const [step, setStep] = useState<Step>('details');
  const [formData, setFormData] = useState({
    fullName: '',
    email: '',
    phone: '',
    partySize: '2',
    date: firstOpenDate(),
    cycle: '',
    time: '',
    specialRequests: '',
    policyAgreed: false,
    course: '' as '' | 'casual' | 'premium',
  });

  const [slotAvailability, setSlotAvailability] = useState<Record<string, boolean>>(DEFAULT_SLOT_AVAILABILITY);
  const [isCheckingAvailability, setIsCheckingAvailability] = useState(false);
  const [showLargeGroupMessage, setShowLargeGroupMessage] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [paymentToken, setPaymentToken] = useState<string | null>(null);
  const [cardReady, setCardReady] = useState(DEV_MODE);
  // Bumping this remounts SquarePaymentForm, giving a fresh Square card element.
  // A Square card instance can't be re-tokenized after a failed attempt, so we
  // recreate it after every failed confirm (same effect as reloading the page).
  const [cardFormKey, setCardFormKey] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [graph, setGraph] = useState<TableGraph | null>(null);
  const [isDateClosed, setIsDateClosed] = useState(false);
  const [isSameDayClosed, setIsSameDayClosed] = useState(false);
  const [closedDates, setClosedDates] = useState<string[]>([]);
  const paymentFormRef = React.useRef<SquarePaymentFormHandle>(null);
  const [courseCapacityUsed, setCourseCapacityUsed] = useState<Record<1|2, number>>({1: 0, 2: 0});
  const [expandedCourse, setExpandedCourse] = useState<'casual' | 'premium' | null>(null);

  useEffect(() => {
    supabase
      .from('closed_dates')
      .select('date')
      .gte('date', localToday())
      .lte('date', MAX_BOOKING_DATE)
      .then(({ data }) => {
        if (data) {
          const dates = data.map((r: { date: string }) => r.date);
          setClosedDates(dates);
          setFormData(prev => {
            if (dates.includes(prev.date)) {
              return { ...prev, date: firstOpenDate(dates), cycle: '', time: '' };
            }
            return prev;
          });
        }
      });
  }, []);

  useEffect(() => {
    let cancelled = false;

    setIsDateClosed(false);
    setIsSameDayClosed(false);

    if (!formData.date || !formData.partySize) {
      setSlotAvailability(DEFAULT_SLOT_AVAILABILITY);
      return;
    }

    const checkAvailability = async () => {
      setIsCheckingAvailability(true);
      try {
        const [snapshot, tablesRes, combinationsRes, settingsRes, closedDateRes] = await Promise.all([
          fetchBookingSnapshot(formData.date),
          supabase.from('tables').select('*'),
          supabase.from('table_combinations').select('*'),
          supabase.from('restaurant_settings').select('party_of_one_enabled').single(),
          supabase.from('closed_dates').select('date').eq('date', formData.date).maybeSingle(),
        ]);

        if (cancelled) return;

        if (closedDateRes.data) {
          setIsDateClosed(true);
          setSlotAvailability({ '18:00': false, '20:00': false, '20:30': false, '21:00': false });
          return;
        }

        if (isSameDayCutoffPassed(formData.date)) {
          setIsSameDayClosed(true);
          setSlotAvailability({ '18:00': false, '20:00': false, '20:30': false, '21:00': false });
          return;
        }

        const existingReservations: Reservation[] = snapshot.reservations;
        const allAssignments: TableAssignment[] = snapshot.assignments;
        const builtGraph = buildTableGraph(tablesRes.data ?? [], combinationsRes.data ?? []);
        setGraph(builtGraph);
        const partyOfOneEnabled = settingsRes.data?.party_of_one_enabled ?? false;
        const partySize = parseInt(formData.partySize);

        const newAvailability: Record<string, boolean> = {};

        if ((partySize === 1 && !partyOfOneEnabled) || partySize >= 19) {
          for (const slot of ALL_SLOTS) {
            newAvailability[slot.time] = false;
          }
        } else {
          // Run assignCycle once per cycle — arrival_time is irrelevant to assignment.
          const cycleAvailability = new Map<1 | 2, boolean>();
          for (const cycleNum of [1, 2] as const) {
            const cycleRsvs = existingReservations.filter(r => r.cycle === cycleNum);
            const lockedIds = new Set(
              cycleRsvs.filter(r => r.status === 'seated' || r.locked === true).map(r => r.id)
            );
            const unlockedRsvs = cycleRsvs.filter(r => !lockedIds.has(r.id));
            const preOccupied = new Set(
              allAssignments
                .filter(a => a.cycle === cycleNum && lockedIds.has(a.reservation_id!))
                .flatMap(a => physicalTables(a.table_name))
            );
            const testRes: Reservation = {
              id: 'availability-check', created_at: new Date().toISOString(),
              name: '', email: '', phone: '',
              party_size: partySize, date: formData.date, cycle: cycleNum,
              arrival_time: '', status: 'pending', notes: null,
              shared_table: false, shared_table_consent: false, square_card_token: null,
            };
            const baseline = assignCycle(unlockedRsvs, builtGraph, preOccupied);
            const baselineUnassignedIds = new Set(baseline.unassigned.map(r => r.id));
            const withNew = assignCycle([...unlockedRsvs, testRes], builtGraph, preOccupied);
            cycleAvailability.set(cycleNum,
              !withNew.unassigned.some(r => r.id === 'availability-check') &&
              !withNew.unassigned.some(r => r.id !== 'availability-check' && !baselineUnassignedIds.has(r.id))
            );
          }

          for (const slot of ALL_SLOTS) {
            newAvailability[slot.time] = cycleAvailability.get(slot.cycle)!;
          }
        }

        setSlotAvailability(newAvailability);

        const courseCounts: Record<1|2, number> = {1: 0, 2: 0};
        for (const r of existingReservations) {
          if (r.course_menu) {
            const c = r.cycle as 1 | 2;
            courseCounts[c] = (courseCounts[c] ?? 0) + (r.course_guest_count ?? r.party_size);
          }
        }
        setCourseCapacityUsed(courseCounts);
      } catch (err) {
        console.error('Availability check failed', err);
        if (!cancelled) {
          setSlotAvailability(DEFAULT_SLOT_AVAILABILITY);
        }
      } finally {
        if (!cancelled) setIsCheckingAvailability(false);
      }
    };

    checkAvailability();
    return () => { cancelled = true; };
  }, [formData.date, formData.partySize]);

  const handleInputChange = (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => {
    const { name, value } = e.target;
    if (name === 'date' || name === 'partySize') {
      setFormData(prev => ({ ...prev, [name]: value, time: '', cycle: '', course: '', policyAgreed: prev.course ? false : prev.policyAgreed }));
    } else {
      setFormData(prev => ({ ...prev, [name]: value }));
    }
    if (name === 'partySize') {
      setShowLargeGroupMessage(parseInt(value) >= 19);
    }
  };

  const handleTimeClick = (time: string, cycle: '1' | '2') => {
    setFormData(prev => ({ ...prev, time, cycle, course: '', policyAgreed: prev.course ? false : prev.policyAgreed }));
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    // The Square payment token is single-use and is minted at Confirm time
    // (in confirmReservation), so every attempt — including retries — gets a
    // fresh token. Here we only advance to the review step. The card fields are
    // already validated via `cardReady` (part of isFormValid).
    setStep('summary');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const doInsert = async (reservationRow: {
    name: string; email: string; phone: string; party_size: number;
    date: string; cycle: 1 | 2; arrival_time: string;
    status: 'pending'; notes: string | null;
    shared_table: boolean; shared_table_consent: boolean;
    square_card_token: string | null; cancellation_token: string;
    course_menu?: 'casual' | 'premium' | null;
    course_guest_count?: number | null;
  }) => {
    const isDevBypass = reservationRow.square_card_token === 'dev-token-bypass';
    const token = isDevBypass ? null : reservationRow.square_card_token;
    const cleanedRow = isDevBypass
      ? { ...reservationRow, square_card_token: null }
      : reservationRow;

    const CARD_INVALID =
      'Your card could not be verified. Please check your card number, expiry, and CVV, then go back and re-enter your card. / カードを確認できませんでした。カード番号・有効期限・CVVをご確認の上、戻って再入力してください。';
    const CARD_UNVERIFIED =
      'We could not reach our payment processor to verify your card. Please try again in a moment. / 決済処理に接続できませんでした。少し時間をおいて再度お試しください。';

    // Card save is blocking: a fake/invalid card must stop the booking, not slip through.
    let cardOnFile: { square_customer_id: string; square_card_id: string } | null = null;
    if (token) {
      let cardRes: Response;
      try {
        cardRes = await fetch('/api/square/save-card', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            nonce: token,
            name: cleanedRow.name,
            email: cleanedRow.email,
          }),
        });
      } catch {
        throw new Error(CARD_UNVERIFIED);
      }
      if (!cardRes.ok) {
        // 400 INVALID_CARD_DATA from Square → fake/invalid card; 5xx → processor issue
        throw new Error(cardRes.status >= 500 ? CARD_UNVERIFIED : CARD_INVALID);
      }
      cardOnFile = await cardRes.json();
    } else if (!isDevBypass) {
      // No token outside dev bypass → never insert a reservation without a card on file
      throw new Error(CARD_INVALID);
    }

    // The id is generated here so we don't need to read the row back after inserting
    // (the public can't read reservations once the open read policy is removed).
    const reservationId = crypto.randomUUID();
    const rowToInsert = { id: reservationId, ...(cardOnFile ? { ...cleanedRow, ...cardOnFile } : cleanedRow) };

    const { error: resError } = await supabase
      .from('reservations')
      .insert([rowToInsert]);

    if (resError) throw resError;

    // Fire confirmation email — non-blocking, booking succeeds regardless
    const supabaseUrl = (import.meta as any).env.VITE_SUPABASE_URL;
    fetch(`${supabaseUrl}/functions/v1/send-booking-confirmation`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reservation_id: reservationId, site_url: window.location.origin }),
    }).catch(err => console.error('Confirmation email failed:', err));

    setStep('success');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  // Remount the Square card element (fresh instance) and reset its ready state.
  const resetCardField = () => {
    setCardFormKey(k => k + 1);
    setCardReady(false);
  };

  const confirmReservation = async () => {
    setIsSubmitting(true);
    setError(null);

    try {
      const cycleNum = parseInt(formData.cycle) as 1 | 2;
      const partySize = parseInt(formData.partySize);

      // Always re-fetch reservations and settings (need fresh data at confirm time).
      // Reuse graph from the availability check — tables/combos never change per session.
      // fetchBookingSnapshot throws on error, so the booking never proceeds on missing data.
      const [snapshot, settingsRes] = await Promise.all([
        fetchBookingSnapshot(formData.date),
        supabase.from('restaurant_settings').select('party_of_one_enabled').single(),
      ]);

      let resolvedGraph = graph;
      if (!resolvedGraph) {
        const [tablesRes, combinationsRes] = await Promise.all([
          supabase.from('tables').select('*'),
          supabase.from('table_combinations').select('*'),
        ]);
        if (tablesRes.error) throw tablesRes.error;
        if (combinationsRes.error) throw combinationsRes.error;
        resolvedGraph = buildTableGraph(tablesRes.data ?? [], combinationsRes.data ?? []);
      }

      const existingReservations: Reservation[] = snapshot.reservations;
      const allAssignments: TableAssignment[] = snapshot.assignments;
      const partyOfOneEnabled = settingsRes.data?.party_of_one_enabled ?? false;

      const newReservation: Reservation = {
        id: 'capacity-check',
        created_at: new Date().toISOString(),
        name: formData.fullName,
        email: formData.email,
        phone: formData.phone,
        party_size: partySize,
        date: formData.date,
        cycle: cycleNum,
        arrival_time: formData.time,
        status: 'pending',
        notes: formData.specialRequests || null,
        shared_table: false,
        shared_table_consent: false,
        square_card_token: paymentToken,
      };

      if (formData.date > MAX_BOOKING_DATE) {
        setError('Reservations cannot be made more than 3 months in advance. / 3ヶ月以上先のご予約はお受けできません。');
        return;
      }
      if (isSameDayCutoffPassed(formData.date)) {
        setError(SAME_DAY_CLOSED_MSG);
        return;
      }
      if (formData.course && isCourseCutoffPassed(formData.date, formData.time)) {
        setError('Course reservations must be made more than 72 hours before your reservation time. Please go back and choose "No course". / コースのご予約はご予約時間の72時間前までとなります。戻って「コースなし」をお選びください。');
        return;
      }
      const selectedMonth = parseISO(formData.date).getMonth();
      if (selectedMonth >= 3 && selectedMonth <= 10) {
        setError('Karabina is only open December through March. / カラビナは12月〜3月のみ営業しています。');
        return;
      }
      if (partySize === 1 && !partyOfOneEnabled) {
        setError('Single-guest reservations are not currently available online. Please call us to book.');
        return;
      }
      if (partySize >= 19) {
        setError('For parties of 19 or more, please call us directly at 0136-50-2850.');
        return;
      }

      const cycleReservations = existingReservations.filter(r => r.cycle === cycleNum);
      const lockedIds = new Set(
        cycleReservations.filter(r => r.status === 'seated' || r.locked === true).map(r => r.id)
      );
      const unlockedReservations = cycleReservations.filter(r => !lockedIds.has(r.id));
      const preOccupied = new Set(
        allAssignments
          .filter(a => a.cycle === cycleNum && lockedIds.has(a.reservation_id!))
          .flatMap(a => physicalTables(a.table_name))
      );
      const baseline = assignCycle(unlockedReservations, resolvedGraph, preOccupied);
      const baselineUnassignedIds = new Set(baseline.unassigned.map(r => r.id));
      const capacityCheck = assignCycle([...unlockedReservations, newReservation], resolvedGraph, preOccupied);
      const rejected =
        capacityCheck.unassigned.some(r => r.id === 'capacity-check') ||
        capacityCheck.unassigned.some(r => r.id !== 'capacity-check' && !baselineUnassignedIds.has(r.id));

      if (rejected) {
        if (cycleNum === 1) {
          const cycle2Rsvs = existingReservations.filter(r => r.cycle === 2);
          const cycle2LockedIds = new Set(
            cycle2Rsvs.filter(r => r.status === 'seated' || r.locked === true).map(r => r.id)
          );
          const cycle2Unlocked = cycle2Rsvs.filter(r => !cycle2LockedIds.has(r.id));
          const cycle2PreOccupied = new Set(
            allAssignments
              .filter(a => a.cycle === 2 && cycle2LockedIds.has(a.reservation_id!))
              .flatMap(a => physicalTables(a.table_name))
          );
          const c2Baseline = assignCycle(cycle2Unlocked, resolvedGraph, cycle2PreOccupied);
          const c2BaselineIds = new Set(c2Baseline.unassigned.map(r => r.id));
          const cycle2Check = assignCycle([...cycle2Unlocked, { ...newReservation, cycle: 2 }], resolvedGraph, cycle2PreOccupied);
          const c2Accepted =
            !cycle2Check.unassigned.some(r => r.id === 'capacity-check') &&
            !cycle2Check.unassigned.some(r => r.id !== 'capacity-check' && !c2BaselineIds.has(r.id));
          if (c2Accepted) {
            setError('Cycle 1 is fully booked for that date. Cycle 2 still has availability — would you like to switch?');
            return;
          }
        }
        setError('No seating is available for your party size on that date.');
        return;
      }

      // Mint a FRESH single-use payment token right before saving the card.
      // Square tokens are burnt on use (success or failure), so re-tokenizing
      // here guarantees every Confirm — including a retry after a failed attempt
      // — sends a valid, unused token.
      let freshToken: string | null;
      if (DEV_MODE) {
        freshToken = 'dev-token-bypass';
      } else if (paymentFormRef.current) {
        freshToken = await paymentFormRef.current.tokenize();
        if (!freshToken) {
          setError('Please re-check your card details and try again. / カード情報をご確認の上、もう一度お試しください。');
          resetCardField();
          return;
        }
      } else {
        setError('The payment form could not be loaded. Please refresh the page and try again. / 決済フォームを読み込めませんでした。ページを更新してください。');
        return;
      }

      await doInsert({
        name: formData.fullName,
        email: formData.email,
        phone: formData.phone,
        party_size: partySize,
        date: formData.date,
        cycle: cycleNum,
        arrival_time: formData.time,
        status: 'pending' as const,
        notes: formData.specialRequests || null,
        shared_table: false,
        shared_table_consent: false,
        square_card_token: freshToken,
        cancellation_token: crypto.randomUUID(),
        course_menu: (formData.course as 'casual' | 'premium') || null,
        course_guest_count: formData.course ? partySize : null,
      });
    } catch (err: any) {
      setError(err.message ?? 'An unexpected error occurred.');
      // A Square card element can't be re-tokenized after a failed attempt —
      // recreate it so the next Confirm (after going Back) uses a clean element.
      resetCardField();
    } finally {
      setIsSubmitting(false);
    }
  };

  const selectedCycle = formData.cycle ? (parseInt(formData.cycle) as 1 | 2) : null;
  // Courses must be booked more than 72h before the seating (ingredients are bought in advance).
  // Before a time is picked, the earliest seating that day (18:00) is used.
  const courseDeadlinePassed = !formData.date ||
    isCourseCutoffPassed(formData.date, formData.time || (selectedCycle === 2 ? '20:00' : '18:00'));
  // Cancellation policy the guest agrees to: the course rule with their real figures when a course
  // is selected (the whole party takes the course online), otherwise the standard ¥3,000 rule.
  const selectedCourse = formData.course && formData.date
    ? courseInfo({
        name: '', date: formData.date, arrival_time: formData.time || (selectedCycle === 2 ? '20:00' : '18:00'),
        party_size: parseInt(formData.partySize), course_menu: formData.course, course_guest_count: parseInt(formData.partySize),
      })
    : null;
  const policyText = selectedCourse
    ? {
        en: `${selectedCourse.nameEn}: ¥${selectedCourse.unitPrice.toLocaleString()} × ${selectedCourse.guests} = ¥${selectedCourse.total.toLocaleString()}. Free cancellation until ${fmtJst(selectedCourse.freeCancelUntil, 'en-GB')} (JST), 72 hours before your reservation. After that, or in the case of a no-show, 100% of the course price (¥${selectedCourse.total.toLocaleString()}) will be charged. Guests who have not arrived within 30 minutes of their reservation time will be considered a no-show.`,
        jp: `${selectedCourse.nameJa}：¥${selectedCourse.unitPrice.toLocaleString()} × ${selectedCourse.guests}名 = ¥${selectedCourse.total.toLocaleString()}。${fmtJst(selectedCourse.freeCancelUntil, 'ja-JP')}（ご予約時間の72時間前）まで無料でキャンセルいただけます。それ以降のキャンセル、またはご来店がない場合は、コース料金の100%（¥${selectedCourse.total.toLocaleString()}）を申し受けます。予約時間から30分以内にご来店がない場合はノーショーとみなされます。`,
      }
    : { en: tEn('booking.policy.en'), jp: tJp('booking.policy.jp') };

  const courseAvailableForCycle =
    selectedCycle !== null &&
    !courseDeadlinePassed &&
    (10 - (courseCapacityUsed[selectedCycle] ?? 0)) >= parseInt(formData.partySize);

  const isFormValid =
    formData.fullName.trim() !== '' &&
    formData.email.trim() !== '' &&
    formData.phone.trim() !== '' &&
    formData.date !== '' &&
    formData.time !== '' &&
    formData.policyAgreed;

  if (step === 'success') {
    return (
      <div className="min-h-screen bg-brown text-cream flex flex-col">
        <Nav />
        <main className="flex-grow flex items-center justify-center p-6 pt-40 pb-20">
          <motion.div
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            className="max-w-xl w-full bg-brown/50 p-8 md:p-12 rounded-[2rem] shadow-xl text-center space-y-8 border-2 border-cream/10 backdrop-blur-md"
          >
            <div className="w-20 h-20 bg-green-500/10 text-green-500 rounded-full flex items-center justify-center mx-auto">
              <Check className="w-10 h-10" />
            </div>
            <div className="space-y-4">
              <h1 className="text-3xl font-bold tracking-tight">
                {tEn('booking.success.title')}
                <span className="block text-xl opacity-60 mt-1 tracking-normal font-medium">{tJp('booking.success.title')}</span>
              </h1>
              <div className="text-lg opacity-80 space-y-0.5">
                <p>{tEn('booking.success.message')}</p>
                <p className="text-base opacity-80">{tJp('booking.success.message')}</p>
              </div>
            </div>

            <div className="bg-white/5 p-6 rounded-xl text-left space-y-3 border border-cream/10">
              <h3 className="font-bold border-b border-cream/10 pb-2 mb-2 text-xs uppercase tracking-widest opacity-40">
                {tEn('booking.success.summary')} / {tJp('booking.success.summary')}
              </h3>
              <p className="flex justify-between">
                <span className="flex flex-col gap-0">
                  <span>{tEn('booking.success.name')}</span>
                  <span className="text-xs opacity-60">{tJp('booking.success.name')}</span>
                </span>
                <strong>{formData.fullName}</strong>
              </p>
              <p className="flex justify-between">
                <span className="flex flex-col gap-0">
                  <span>{tEn('booking.success.date')}</span>
                  <span className="text-xs opacity-60">{tJp('booking.success.date')}</span>
                </span>
                <strong>{formData.date}</strong>
              </p>
              <p className="flex justify-between">
                <span className="flex flex-col gap-0">
                  <span>{tEn('booking.success.time')}</span>
                  <span className="text-xs opacity-60">{tJp('booking.success.time')}</span>
                </span>
                <strong>{formData.time || formData.cycle}</strong>
              </p>
              <p className="flex justify-between">
                <span className="flex flex-col gap-0">
                  <span>{tEn('booking.success.guests')}</span>
                  <span className="text-xs opacity-60">{tJp('booking.success.guests')}</span>
                </span>
                <strong>{formData.partySize}</strong>
              </p>
              {formData.course && (
                <p className="flex justify-between">
                  <span className="flex flex-col gap-0">
                    <span>Course / コース</span>
                  </span>
                  <strong>{formData.course === 'casual' ? 'Casual ¥8,000' : 'Premium ¥12,000'}</strong>
                </p>
              )}
            </div>

            <div className="text-sm text-orange font-medium max-w-sm mx-auto space-y-0.5">
              <p>{tEn('booking.success.note')}</p>
              <p className="opacity-80">{tJp('booking.success.note')}</p>
            </div>

            <div className="bg-white/5 border border-cream/10 rounded-xl px-6 py-4 text-sm text-center space-y-1">
              <p className="opacity-80">
                {tEn('booking.success.email_sent')} / {tJp('booking.success.email_sent')} <strong>{formData.email}</strong>
              </p>
              <div className="opacity-50 text-xs space-y-0.5">
                <p>{tEn('booking.success.cancel_via_email')}</p>
                <p>{tJp('booking.success.cancel_via_email')}</p>
              </div>
            </div>

            <Link
              to="/"
              className="inline-block px-10 py-4 bg-cream text-brown rounded-full font-bold uppercase tracking-widest hover:scale-105 transition-transform"
            >
              <span className="flex flex-col items-center gap-0.5 leading-tight">
                <span>{tEn('booking.success.home')}</span>
                <span className="text-xs opacity-80 font-medium normal-case tracking-normal">{tJp('booking.success.home')}</span>
              </span>
            </Link>
          </motion.div>
        </main>
        <Footer />
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-brown text-cream flex flex-col">
      <Nav />

      <main className="flex-grow p-4 md:p-8 pt-32 lg:pt-40 pb-20 max-w-4xl mx-auto w-full">
        <div className="flex flex-col md:flex-row gap-8 items-start">

          {/* Form Content */}
          <div className="flex-grow w-full space-y-8">
            <header className="space-y-2">
              <h1 className="text-4xl md:text-5xl font-bold tracking-tighter uppercase">
                {tEn('booking.title')}
                <span className="block text-2xl md:text-3xl opacity-60 mt-1 tracking-normal normal-case font-bold">{tJp('booking.title')}</span>
              </h1>
            </header>

            {showLargeGroupMessage ? (
              <motion.div
                initial={{ opacity: 0, scale: 0.95 }}
                animate={{ opacity: 1, scale: 1 }}
                className="bg-orange/10 border-2 border-orange p-8 rounded-2xl text-center space-y-6"
              >
                <div className="w-16 h-16 bg-orange/20 text-orange rounded-full flex items-center justify-center mx-auto">
                  <Phone className="w-8 h-8" />
                </div>
                <div className="text-xl font-medium leading-relaxed space-y-1">
                  <p>{tEn('booking.large_group')}</p>
                  <p className="text-base opacity-80">{tJp('booking.large_group')}</p>
                </div>
                <a
                  href="tel:0136502850"
                  className="inline-block px-8 py-3 bg-orange text-white rounded-full font-bold uppercase tracking-widest hover:scale-105 transition-transform"
                >
                  Call 0136-50-2850
                </a>
                <button
                  onClick={() => setFormData(prev => ({ ...prev, partySize: '18' }))}
                  className="block w-full text-xs underline opacity-50 pt-4"
                >
                  <span className="flex flex-col items-center gap-0.5">
                    <span>{tEn('booking.change_party')}</span>
                    <span className="opacity-80">{tJp('booking.change_party')}</span>
                  </span>
                </button>
              </motion.div>
            ) : (
              <form onSubmit={handleSubmit} className="space-y-10">
                {/* 1. Basic Info */}
                <div className="grid md:grid-cols-2 gap-6">
                  <div className="space-y-2">
                    <label className="text-xs uppercase tracking-widest font-bold flex items-start gap-2">
                      <User className="w-3 h-3 mt-0.5 shrink-0" />
                      <span className="flex flex-col gap-0.5">
                        <span>{tEn('booking.full_name')} *</span>
                        <span className="opacity-70 normal-case tracking-normal font-medium">{tJp('booking.full_name')}</span>
                      </span>
                    </label>
                    <input
                      required
                      type="text"
                      name="fullName"
                      value={formData.fullName}
                      onChange={handleInputChange}
                      placeholder={tEn('booking.placeholder.name')}
                      className="w-full bg-white/5 border border-cream/20 rounded-xl px-4 py-3 focus:ring-2 focus:ring-orange/50 text-cream placeholder:text-cream/30 outline-none transition-all"
                    />
                  </div>
                  <div className="space-y-2">
                    <label className="text-xs uppercase tracking-widest font-bold flex items-start gap-2">
                      <Mail className="w-3 h-3 mt-0.5 shrink-0" />
                      <span className="flex flex-col gap-0.5">
                        <span>{tEn('booking.email')} *</span>
                        <span className="opacity-70 normal-case tracking-normal font-medium">{tJp('booking.email')}</span>
                      </span>
                    </label>
                    <input
                      required
                      type="email"
                      name="email"
                      value={formData.email}
                      onChange={handleInputChange}
                      placeholder="karabina@example.com"
                      className="w-full bg-white/5 border border-cream/20 rounded-xl px-4 py-3 focus:ring-2 focus:ring-orange/50 text-cream placeholder:text-cream/30 outline-none transition-all"
                    />
                  </div>
                  <div className="space-y-2">
                    <label className="text-xs uppercase tracking-widest font-bold flex items-start gap-2">
                      <Phone className="w-3 h-3 mt-0.5 shrink-0" />
                      <span className="flex flex-col gap-0.5">
                        <span>{tEn('booking.phone')} *</span>
                        <span className="opacity-70 normal-case tracking-normal font-medium">{tJp('booking.phone')}</span>
                      </span>
                    </label>
                    <input
                      required
                      type="tel"
                      name="phone"
                      value={formData.phone}
                      onChange={handleInputChange}
                      placeholder={tEn('booking.placeholder.phone')}
                      className="w-full bg-white/5 border border-cream/20 rounded-xl px-4 py-3 focus:ring-2 focus:ring-orange/50 text-cream placeholder:text-cream/30 outline-none transition-all"
                    />
                  </div>
                  <div className="space-y-2">
                    <label className="text-xs uppercase tracking-widest font-bold flex items-start gap-2">
                      <Users className="w-3 h-3 mt-0.5 shrink-0" />
                      <span className="flex flex-col gap-0.5">
                        <span>{tEn('booking.party_size')} *</span>
                        <span className="opacity-70 normal-case tracking-normal font-medium">{tJp('booking.party_size')}</span>
                      </span>
                    </label>
                    <select
                      required
                      name="partySize"
                      value={formData.partySize}
                      onChange={handleInputChange}
                      className="w-full bg-brown border border-cream/20 rounded-xl px-4 py-3 focus:ring-2 focus:ring-orange/50 text-cream outline-none transition-all appearance-none"
                    >
                      {[...Array(19)].map((_, i) => (
                        <option key={i + 1} value={i + 1} className="bg-brown text-cream">
                          {i === 18 ? '19+' : `${i + 1} ${tEn(i === 0 ? 'booking.party.person' : 'booking.party.people')} / ${tJp(i === 0 ? 'booking.party.person' : 'booking.party.people')}`}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                {/* 2. Date & Time */}
                <div className="space-y-6">
                  <div className="space-y-2">
                    <label className="text-xs uppercase tracking-widest font-bold flex items-start gap-2">
                      <Calendar className="w-3 h-3 mt-0.5 shrink-0" />
                      <span className="flex flex-col gap-0.5">
                        <span>{tEn('booking.date')} *</span>
                        <span className="opacity-70 normal-case tracking-normal font-medium">{tJp('booking.date')}</span>
                      </span>
                    </label>
                    <div className="text-xs text-cream/50 space-y-0.5">
                      <p>{tEn('booking.date_limit')}</p>
                      <p className="opacity-75">{tJp('booking.date_limit')}</p>
                    </div>
                    <DatePicker
                      value={formData.date}
                      onChange={(d) => setFormData(prev => ({ ...prev, date: d, cycle: '', time: '' }))}
                      max={MAX_BOOKING_DATE}
                      closedDates={closedDates}
                    />
                  </div>

                  <div className="space-y-4">
                    <label className="text-xs uppercase tracking-widest font-bold flex items-start gap-2">
                      <Clock className="w-3 h-3 mt-0.5 shrink-0" />
                      <span className="flex flex-col gap-0.5">
                        <span>{tEn('booking.cycle')} *</span>
                        <span className="opacity-70 normal-case tracking-normal font-medium">{tJp('booking.cycle')}</span>
                      </span>
                    </label>

                    {isCheckingAvailability && (
                      <p className="text-xs opacity-50 animate-pulse">Checking availability…</p>
                    )}

                    <div className="grid md:grid-cols-2 gap-4">
                      {/* Cycle 1 */}
                      <div className="space-y-2">
                        <p className="text-[10px] uppercase font-bold opacity-40">{tEn('booking.cycle1')} / {tJp('booking.cycle1')}</p>
                        <div className="flex gap-2">
                          {CYCLE_1_TIMES.map(time => {
                            const available = slotAvailability[time] ?? true;
                            return (
                              <div key={time} className="flex-1 flex flex-col items-center gap-1">
                                <button
                                  type="button"
                                  disabled={!available || isCheckingAvailability}
                                  onClick={() => handleTimeClick(time, '1')}
                                  className={cn(
                                    "w-full py-3 rounded-xl border-2 transition-all font-bold",
                                    formData.time === time
                                      ? "bg-cream text-brown border-cream"
                                      : !available
                                        ? "bg-white/5 text-cream/20 border-white/5 cursor-not-allowed"
                                        : "bg-transparent border-cream/10 hover:border-orange/50"
                                  )}
                                >
                                  {time}
                                </button>
                                {!available && !isCheckingAvailability && (
                                  <span className="text-[10px] text-orange/70 font-medium">{isSameDayClosed ? 'Call us / お電話ください' : 'Not available / 満席'}</span>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      </div>

                      {/* Cycle 2 */}
                      <div className="space-y-2">
                        <p className="text-[10px] uppercase font-bold opacity-40">{tEn('booking.cycle2')} / {tJp('booking.cycle2')}</p>
                        <div className="flex gap-2">
                          {CYCLE_2_TIMES.map(time => {
                            const available = slotAvailability[time] ?? true;
                            return (
                              <div key={time} className="flex-1 flex flex-col items-center gap-1">
                                <button
                                  type="button"
                                  disabled={!available || isCheckingAvailability}
                                  onClick={() => handleTimeClick(time, '2')}
                                  className={cn(
                                    "w-full py-3 rounded-xl border-2 transition-all font-bold",
                                    formData.time === time
                                      ? "bg-cream text-brown border-cream"
                                      : !available
                                        ? "bg-white/5 text-cream/20 border-white/5 cursor-not-allowed"
                                        : "bg-transparent border-cream/10 hover:border-orange/50"
                                  )}
                                >
                                  {time}
                                </button>
                                {!available && !isCheckingAvailability && (
                                  <span className="text-[10px] text-orange/70 font-medium">{isSameDayClosed ? 'Call us / お電話ください' : 'Not available / 満席'}</span>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    </div>

                    {!isCheckingAvailability && isDateClosed && (
                      <div className="text-sm text-orange font-medium mt-1 space-y-0.5">
                        <p>This date is closed. Please select another date.</p>
                        <p className="opacity-80">この日は定休日です。別の日程をお選びください。</p>
                      </div>
                    )}
                    {!isCheckingAvailability && isSameDayClosed && (
                      <div className="text-sm text-orange font-medium mt-1 space-y-0.5">
                        <p>For reservations for today, please call <a href={`tel:${RESTAURANT_PHONE.replace(/-/g, '')}`} className="underline font-bold">{RESTAURANT_PHONE}</a>.</p>
                        <p className="opacity-80">本日のご予約はお電話にて承ります。<a href={`tel:${RESTAURANT_PHONE.replace(/-/g, '')}`} className="underline font-bold">{RESTAURANT_PHONE}</a></p>
                      </div>
                    )}
                    {!isCheckingAvailability && !isDateClosed && !isSameDayClosed && Object.values(slotAvailability).every(v => !v) && (
                      <div className="text-sm text-orange font-medium mt-1 space-y-0.5">
                        <p>No availability for {formData.partySize} {parseInt(formData.partySize) === 1 ? 'guest' : 'guests'} on this date. Please try another date.</p>
                        <p className="opacity-80">{formData.partySize}名様のご利用可能な席がございません。別の日程をお選びください。</p>
                      </div>
                    )}
                  </div>
                </div>

                {/* 3. Course Menu */}
                {formData.time && (
                  <div className="space-y-4">
                    <label className="text-xs uppercase tracking-widest font-bold flex items-start gap-2">
                      <UtensilsCrossed className="w-3 h-3 mt-0.5 shrink-0" />
                      <span className="flex flex-col gap-0.5">
                        <span>Course Menu</span>
                        <span className="opacity-70 normal-case tracking-normal font-medium">コース料理（任意）</span>
                      </span>
                    </label>

                    {courseDeadlinePassed ? (
                      <div className="bg-white/5 border border-cream/10 rounded-xl px-4 py-3 text-sm text-cream/50 space-y-0.5">
                        <p>Course reservations must be made more than 72 hours before your reservation time.</p>
                        <p className="opacity-75">コースのご予約はご予約時間の72時間前までとなります。</p>
                      </div>
                    ) : !courseAvailableForCycle ? (
                      <div className="bg-white/5 border border-cream/10 rounded-xl px-4 py-3 text-sm text-cream/50 space-y-0.5">
                        <p>Course menu is fully booked for this session.</p>
                        <p className="opacity-75">コースメニューは満席です。</p>
                      </div>
                    ) : (
                      <div className="space-y-3">
                        {/* Casual course card */}
                        <div
                          onClick={() => setFormData(prev => ({ ...prev, course: prev.course === 'casual' ? '' : 'casual', policyAgreed: false }))}
                          className={cn(
                            "cursor-pointer border-2 rounded-2xl p-4 transition-all",
                            formData.course === 'casual' ? "border-orange/60 bg-white/5" : "border-cream/10 hover:border-cream/30"
                          )}
                        >
                          <div className="flex items-start justify-between mb-2">
                            <div>
                              <p className="text-[11px] text-orange/80 font-medium tracking-wider uppercase">¥8,000 per person</p>
                              <p className="text-sm opacity-60 mt-0.5">カジュアル和食コース</p>
                              <p className="font-medium mt-0.5">Casual Japanese Course</p>
                            </div>
                            {formData.course === 'casual' && <Check className="w-4 h-4 text-orange mt-1 shrink-0" />}
                          </div>
                          <button
                            type="button"
                            onClick={e => { e.stopPropagation(); setExpandedCourse(expandedCourse === 'casual' ? null : 'casual'); }}
                            className="text-[11px] text-cream/40 hover:text-cream/70 underline underline-offset-2 transition-colors"
                          >
                            {expandedCourse === 'casual' ? 'Hide menu ↑' : 'View menu ↓'}
                          </button>
                          {expandedCourse === 'casual' && (
                            <div className="border-t border-cream/10 pt-3 mt-2 space-y-1.5 text-sm">
                              {[['前菜','Three Hokkaido Appetizers','北海道前菜三種'],['椀物','Clear Shrimp Shinjo Soup','海老真薯の清汁'],['刺身','Three Assorted Seasonal Sashimi','旬の刺身三種盛り'],['焼物',"Chef's Daily Grilled Fish",'本日の焼き魚'],['煮物','Yurine Manjū','ゆり根饅頭'],['食事','Kamameshi Crab Rice','蟹の釜飯'],['甘味','Yatsuhashi Ice Cream','八つ橋アイスクリーム']].map(([jp, en, jpDish]) => (
                                <div key={jp} className="flex gap-3">
                                  <span className="text-cream/40 text-xs w-8 shrink-0 pt-0.5">{jp}</span>
                                  <div className="flex flex-col">
                                    <span className="text-cream/80">{en}</span>
                                    <span className="text-cream/50 text-xs">{jpDish}</span>
                                  </div>
                                </div>
                              ))}
                            </div>
                          )}
                        </div>

                        {/* Premium course card */}
                        <div
                          onClick={() => setFormData(prev => ({ ...prev, course: prev.course === 'premium' ? '' : 'premium', policyAgreed: false }))}
                          className={cn(
                            "cursor-pointer border-2 rounded-2xl p-4 transition-all",
                            formData.course === 'premium' ? "border-orange/60 bg-white/5" : "border-cream/10 hover:border-cream/30"
                          )}
                        >
                          <div className="flex items-start justify-between mb-2">
                            <div>
                              <p className="text-[11px] text-orange/80 font-medium tracking-wider uppercase">¥12,000 per person</p>
                              <p className="text-sm opacity-60 mt-0.5">プレミアム北海道コース</p>
                              <p className="font-medium mt-0.5">Premium Hokkaido Course</p>
                            </div>
                            {formData.course === 'premium' && <Check className="w-4 h-4 text-orange mt-1 shrink-0" />}
                          </div>
                          <button
                            type="button"
                            onClick={e => { e.stopPropagation(); setExpandedCourse(expandedCourse === 'premium' ? null : 'premium'); }}
                            className="text-[11px] text-cream/40 hover:text-cream/70 underline underline-offset-2 transition-colors"
                          >
                            {expandedCourse === 'premium' ? 'Hide menu ↑' : 'View menu ↓'}
                          </button>
                          {expandedCourse === 'premium' && (
                            <div className="border-t border-cream/10 pt-3 mt-2 space-y-1.5 text-sm">
                              {[['前菜','Three Hokkaido Appetizers','北海道前菜三種'],['寿司','Seared Kinki Nigiri','喜知次の炙り握り'],['椀物','Clear Shrimp Shinjo Soup','海老真薯の清汁'],['刺身','Hokkaido Sashimi & Fresh Sea Urchin','北海道刺身と生うに'],['焼物','Grilled Wagyu with Mountain Wasabi','和牛の焼物 山わさび添え'],['煮物','Yurine Manjū','ゆり根饅頭'],['食事','Kamameshi Crab Rice','蟹の釜飯'],['甘味','Yatsuhashi Ice Cream','八つ橋アイスクリーム']].map(([jp, en, jpDish]) => (
                                <div key={jp} className="flex gap-3">
                                  <span className="text-cream/40 text-xs w-8 shrink-0 pt-0.5">{jp}</span>
                                  <div className="flex flex-col">
                                    <span className="text-cream/80">{en}</span>
                                    <span className="text-cream/50 text-xs">{jpDish}</span>
                                  </div>
                                </div>
                              ))}
                            </div>
                          )}
                        </div>

                        {/* No course option */}
                        <div
                          onClick={() => setFormData(prev => ({ ...prev, course: '', policyAgreed: prev.course ? false : prev.policyAgreed }))}
                          className={cn(
                            "cursor-pointer border-2 rounded-2xl px-4 py-3 transition-all text-sm",
                            formData.course === '' ? "border-cream/30 bg-white/5 text-cream/80" : "border-cream/10 hover:border-cream/20 text-cream/50"
                          )}
                        >
                          No course — à la carte only / コースなし
                        </div>

                        {formData.course && (
                          <div className="bg-orange/10 border border-orange/20 rounded-xl px-4 py-3 text-xs text-orange/80 leading-relaxed space-y-1">
                            <p><strong>Cancellation:</strong> Free until 72 hours before your reservation time. After that, or in the case of a no-show, 100% of the course price is charged (we purchase ingredients in advance).</p>
                            <p className="opacity-80">ご予約時間の72時間前まで無料でキャンセルいただけます。それ以降のキャンセル、またはご来店がない場合は、食材仕入れのためコース料金の100%を申し受けます。</p>
                            <p className="mt-1 opacity-70">All guests in your party will receive the same course. / ご同席の方全員、同じコースをお選びください。</p>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                )}

                {/* 4. Special Requests */}
                <div className="space-y-2">
                  <label className="text-xs uppercase tracking-widest font-bold flex items-start gap-2">
                    <MessageSquare className="w-3 h-3 mt-0.5 shrink-0" />
                    <span className="flex flex-col gap-0.5">
                      <span>{tEn('booking.special_requests')}</span>
                      <span className="opacity-70 normal-case tracking-normal font-medium">{tJp('booking.special_requests')}</span>
                    </span>
                  </label>
                  <textarea
                    name="specialRequests"
                    value={formData.specialRequests}
                    onChange={handleInputChange}
                    placeholder={tEn('booking.placeholder.requests')}
                    className="w-full bg-white/5 border border-cream/20 rounded-xl px-4 py-3 h-32 focus:ring-2 focus:ring-orange/50 text-cream placeholder:text-cream/30 outline-none transition-all resize-none"
                  />
                </div>

                {/* 4. Cancellation Policy & Payment */}
                <div className="bg-white/5 border border-cream/10 p-6 md:p-8 rounded-[2rem] space-y-6">
                  <div className="space-y-4">
                    <h3 className="text-sm uppercase tracking-widest font-bold flex items-start gap-2 border-b border-cream/10 pb-2">
                      <AlertCircle className="w-4 h-4 text-orange mt-0.5 shrink-0" />
                      <span className="flex flex-col gap-0.5">
                        <span>{tEn('booking.policy.title')}</span>
                        <span className="text-xs normal-case tracking-normal font-medium opacity-75">{tJp('booking.policy.title')}</span>
                      </span>
                    </h3>
                    <div className="space-y-3">
                      <p className="text-sm italic opacity-80 leading-relaxed font-sans">{policyText.en}</p>
                      <p className="text-sm italic opacity-80 leading-relaxed">{policyText.jp}</p>
                    </div>
                  </div>

                  <label className="flex items-start gap-3 cursor-pointer group">
                    <div className="pt-1">
                      <input
                        type="checkbox"
                        required
                        checked={formData.policyAgreed}
                        onChange={(e) => setFormData(prev => ({ ...prev, policyAgreed: e.target.checked }))}
                        className="w-4 h-4 rounded border-cream/30 text-orange focus:ring-orange bg-transparent"
                      />
                    </div>
                    <div className="flex flex-col gap-1">
                      <span className="text-sm font-medium group-hover:text-orange transition-colors">
                        I understand and agree to the cancellation policy.
                      </span>
                      <span className="text-xs font-medium opacity-80 group-hover:text-orange transition-colors">
                        キャンセルポリシーを理解し、同意します。
                      </span>
                    </div>
                  </label>

                  <div className="pt-4 border-t border-cream/10">
                    <div className="mb-2 flex items-center justify-between">
                      <div>
                        <p className="text-sm uppercase font-bold tracking-widest opacity-80">{tEn('booking.cc.title')}</p>
                        <p className="text-xs font-medium opacity-60 normal-case tracking-normal mt-0.5">{tJp('booking.cc.title')}</p>
                      </div>
                      {cardReady && !DEV_MODE && (
                        <div className="flex items-center gap-1.5 text-green-400 text-xs font-bold">
                          <Check className="w-4 h-4" />
                          <span>Verified</span>
                        </div>
                      )}
                    </div>
                    <div className="text-xs opacity-70 mb-6 space-y-0.5">
                      <p>{tEn('booking.cc.desc')}</p>
                      <p className="opacity-75">{tJp('booking.cc.desc')}</p>
                    </div>
                    <div className={cn("min-h-[100px] rounded-xl transition-all duration-300", cardReady && !DEV_MODE ? "ring-2 ring-green-400/30" : "")}>
                      {DEV_MODE ? (
                        <div className="w-full rounded-xl border-2 border-dashed border-cream/20 bg-white/5 px-4 py-6 text-center text-sm text-cream/40">
                          開発モード: カード入力をスキップ
                        </div>
                      ) : (
                        <SquarePaymentForm
                          key={cardFormKey}
                          ref={paymentFormRef}
                          applicationId={SQUARE_APP_ID}
                          locationId={SQUARE_LOCATION_ID}
                          onTokenized={(token) => setPaymentToken(token)}
                          onCardReady={setCardReady}
                        />
                      )}
                    </div>
                    <div className="flex items-center gap-2 mt-4 text-[11px] opacity-50">
                      <ShieldCheck className="w-3.5 h-3.5 shrink-0 text-green-400 opacity-80" />
                      <span>Secured by <strong>Square</strong> · PCI DSS Compliant</span>
                      <span className="opacity-60">· Squareによるセキュア決済</span>
                    </div>
                  </div>
                </div>

                <div className="pt-6">
                  <button
                    type="submit"
                    disabled={!isFormValid}
                    className={cn(
                      "w-full py-5 rounded-full font-bold uppercase tracking-[0.2em] shadow-xl transition-all duration-300",
                      isFormValid
                        ? "bg-orange text-cream hover:bg-orange/90 hover:scale-[1.02] active:scale-95 shadow-orange/20"
                        : "bg-white/5 text-cream/20 cursor-not-allowed border border-cream/10 shadow-none"
                    )}
                  >
                    <span className="flex flex-col items-center gap-0.5 leading-tight">
                      <span>{tEn('booking.confirm')}</span>
                      <span className="text-xs opacity-80 font-medium normal-case tracking-normal">{tJp('booking.confirm')}</span>
                    </span>
                  </button>
                  <div className="text-center text-[10px] uppercase tracking-widest opacity-40 mt-4 space-y-0.5">
                    <p>{tEn('booking.ssl')}</p>
                    <p className="normal-case tracking-normal">{tJp('booking.ssl')}</p>
                  </div>
                </div>
              </form>
            )}
          </div>
        </div>
      </main>

      <Footer />

      {/* Summary Overlay */}
      <AnimatePresence>
        {step === 'summary' && (
          <div className="fixed inset-0 z-[110] flex items-start sm:items-center justify-center p-4 bg-brown/95 backdrop-blur-xl overflow-y-auto">
            <motion.div
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              className="max-w-2xl w-full bg-brown p-6 md:p-12 rounded-[2rem] shadow-2xl border-2 border-cream/20 space-y-6 my-4 sm:my-auto"
            >
              <h2 className="text-3xl font-bold tracking-tight border-b border-cream/10 pb-4 uppercase">
                {tEn('booking.summary.title')}
                <span className="block text-lg opacity-60 mt-1 tracking-normal normal-case font-bold">{tJp('booking.summary.title')}</span>
              </h2>

              <div className="grid md:grid-cols-2 gap-x-8 gap-y-6">
                <div className="space-y-1">
                  <p className="text-[10px] uppercase font-bold opacity-40 tracking-widest text-orange">{tEn('booking.summary.client')} / {tJp('booking.summary.client')}</p>
                  <p className="text-xl font-medium">{formData.fullName}</p>
                  <p className="text-sm opacity-60">{formData.email}</p>
                </div>
                <div className="space-y-1">
                  <p className="text-[10px] uppercase font-bold opacity-40 tracking-widest text-orange">{tEn('booking.summary.schedule')} / {tJp('booking.summary.schedule')}</p>
                  <p className="text-xl font-medium">{formData.date}</p>
                  <p className="text-xl font-medium">{formData.time}</p>
                </div>
                <div className="space-y-1">
                  <p className="text-[10px] uppercase font-bold opacity-40 tracking-widest text-orange">{tEn('booking.summary.party')} / {tJp('booking.summary.party')}</p>
                  <p className="text-xl font-medium">{formData.partySize} {tEn('booking.summary.guests')} / {tJp('booking.summary.guests')}</p>
                </div>
                {formData.course && (
                  <div className="space-y-1">
                    <p className="text-[10px] uppercase font-bold opacity-40 tracking-widest text-orange">Course / コース</p>
                    <p className="text-base font-medium">
                      {formData.course === 'casual' ? 'Casual Japanese Course — ¥8,000' : 'Premium Hokkaido Course — ¥12,000'}
                    </p>
                    <p className="text-xs opacity-50">
                      {formData.course === 'casual' ? 'カジュアル和食コース' : 'プレミアム北海道コース'} × {formData.partySize} guests
                    </p>
                  </div>
                )}
                {formData.specialRequests && (
                  <div className="space-y-1 col-span-2">
                    <p className="text-[10px] uppercase font-bold opacity-40 tracking-widest text-orange">{tEn('booking.summary.requests')} / {tJp('booking.summary.requests')}</p>
                    <p className="text-sm italic opacity-80">"{formData.specialRequests}"</p>
                  </div>
                )}
              </div>

              <div className="bg-orange/10 p-4 rounded-xl border border-orange/20 mt-4">
                <div className="text-xs text-orange font-medium leading-relaxed space-y-1">
                  <p>
                    <AlertCircle className="w-3 h-3 inline mr-1" />
                    <strong>{tEn('booking.summary.warning')}:</strong> {policyText.en}
                  </p>
                  <p className="opacity-80">{policyText.jp}</p>
                </div>
              </div>

              {error && (
                <div className="flex items-start gap-2 bg-red-500/10 border border-red-500/30 rounded-xl p-4">
                  <AlertCircle className="w-4 h-4 text-red-400 mt-0.5 shrink-0" />
                  <p className="text-sm text-red-400">{error}</p>
                </div>
              )}

              <div className="flex flex-col md:flex-row gap-4 pt-4">
                <button
                  onClick={confirmReservation}
                  disabled={isSubmitting}
                  className="flex-grow py-5 bg-orange text-cream rounded-full font-bold uppercase tracking-[0.2em] shadow-xl hover:bg-orange/90 hover:scale-[1.02] active:scale-95 transition-all disabled:opacity-50"
                >
                  <span className="flex flex-col items-center gap-0.5 leading-tight">
                    <span>{isSubmitting ? tEn('booking.confirming') : tEn('booking.finalize')}</span>
                    <span className="text-xs opacity-80 font-medium normal-case tracking-normal">{isSubmitting ? tJp('booking.confirming') : tJp('booking.finalize')}</span>
                  </span>
                </button>
                <button
                  onClick={() => setStep('details')}
                  disabled={isSubmitting}
                  className="px-8 py-5 border-2 border-cream/10 rounded-full font-bold uppercase tracking-[0.2em] hover:bg-cream/5 transition-colors"
                >
                  <span className="flex flex-col items-center gap-0.5 leading-tight">
                    <span>{tEn('booking.back')}</span>
                    <span className="text-xs opacity-80 font-medium normal-case tracking-normal">{tJp('booking.back')}</span>
                  </span>
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>
    </div>
  );
}
