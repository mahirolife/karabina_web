import { createClient } from '@supabase/supabase-js';

// Verifies that a request carries a valid Supabase staff session.
// Files prefixed with "_" are not exposed as Vercel routes.
// Returns null when the caller is verified staff, otherwise the HTTP error to send.
export type StaffAuthFailure = { status: 401 | 500; error: string };

export async function verifyStaff(authHeader: string | undefined): Promise<StaffAuthFailure | null> {
  const url = process.env.VITE_SUPABASE_URL;
  const anonKey = process.env.VITE_SUPABASE_ANON_KEY;
  if (!url || !anonKey) {
    // Fail closed: never allow a charge if we cannot verify the caller.
    return { status: 500, error: 'Server misconfigured: Supabase env vars missing' };
  }

  const token = authHeader?.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  if (!token) return { status: 401, error: 'Unauthorized' };

  const supabase = createClient(url, anonKey, { auth: { persistSession: false } });
  const { data, error } = await supabase.auth.getUser(token);
  if (error || !data.user) return { status: 401, error: 'Unauthorized' };

  return null;
}

export const MAX_CHARGE_YEN = 100_000;
