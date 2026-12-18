import { SquareClient, SquareEnvironment } from 'square';
import { randomUUID } from 'crypto';
import { verifyStaff, MAX_CHARGE_YEN } from '../_staffAuth.js';

const squareClient = new SquareClient({
  token: process.env.SQUARE_ACCESS_TOKEN ?? '',
  environment: process.env.SQUARE_ENVIRONMENT === 'production'
    ? SquareEnvironment.Production
    : SquareEnvironment.Sandbox,
});

export default async function handler(req: any, res: any) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  const authFailure = await verifyStaff(req.headers?.authorization);
  if (authFailure) return res.status(authFailure.status).json({ error: authFailure.error });

  try {
    const { square_customer_id, square_card_id, amount_yen } = req.body;
    if (!square_customer_id || !square_card_id || !amount_yen) {
      return res.status(400).json({ error: 'square_customer_id, square_card_id, and amount_yen are required' });
    }

    const amountYen = Number(amount_yen);
    if (!Number.isInteger(amountYen) || amountYen <= 0) {
      return res.status(400).json({ error: 'amount_yen must be a positive whole number' });
    }
    if (amountYen > MAX_CHARGE_YEN) {
      return res.status(400).json({ error: `amount_yen must not exceed ${MAX_CHARGE_YEN}` });
    }
    const locationId = process.env.VITE_SQUARE_LOCATION_ID;
    if (!locationId) throw new Error('VITE_SQUARE_LOCATION_ID is not set');

    const result = await squareClient.payments.create({
      sourceId: square_card_id,
      idempotencyKey: randomUUID(),
      amountMoney: { amount: BigInt(amountYen), currency: 'JPY' },
      customerId: square_customer_id,
      locationId,
    });

    res.json({ success: true, charge_id: result.payment?.id, amount_yen: amountYen });
  } catch (err: any) {
    console.error('charge error:', err);
    const message = err?.errors?.[0]?.detail ?? err?.message ?? 'Charge failed';
    res.status(400).json({ error: message });
  }
}
