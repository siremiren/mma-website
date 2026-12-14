import pg from 'pg';
import Stripe from 'stripe';
import { Resend } from 'resend';
import { captureMailer } from './sandbox.mjs';
import { mailer } from './mail.mjs';
import { config } from './config.mjs';
import { checkoutService } from './checkout.mjs';

let cached;
export function runtime() {
  if (cached) return cached;
  const settings = config(process.env);
  if (!settings) return null;
  const pool = new pg.Pool({
    connectionString: settings.dbUrl, max: 2, connectionTimeoutMillis: 5000, idleTimeoutMillis: 10000,
  });
  const db = {
    query: (sql, params) => pool.query(sql, params),
    async transaction(work) {
      const conn = await pool.connect();
      try {
        await conn.query('BEGIN');
        const result = await work(conn);
        await conn.query('COMMIT');
        return result;
      } catch (error) {
        await conn.query('ROLLBACK');
        throw error;
      } finally {
        conn.release();
      }
    },
  };
  const stripe = new Stripe(settings.stripeKey, { apiVersion: '2026-11-18.endive', timeout: 5000, maxNetworkRetries: 1 });
  const sendMail = settings.captureMail ? captureMailer(db) : mailer(new Resend(settings.resendKey), settings);
  cached = { settings, stripe, service: checkoutService({ settings, db, stripe, sendMail }) };
  return cached;
}
