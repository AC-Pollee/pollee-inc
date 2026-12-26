import nodemailer from 'nodemailer';
import { config, isProduction } from './config.js';

const transport = config.smtpUrl ? nodemailer.createTransport(config.smtpUrl) : null;

// Without SMTP settings (development only), messages are kept here and printed.
export const outbox = [];

export async function sendMail({ to, subject, text }) {
  if (transport) return transport.sendMail({ from: config.mailFrom, to, subject, text });
  if (isProduction) throw new Error('Email is not set up');
  outbox.push({ to, subject, text });
  if (outbox.length > 100) outbox.shift();
  if (process.env.NODE_ENV !== 'test') console.log(`\n--- test email to ${to}: ${subject}\n${text}\n---\n`);
}

// For notices that must never undo or delay the action they report on.
export const notify = (to, subject, text) => sendMail({ to, subject, text }).then(() => true, (error) => {
  console.error('Email not sent:', error.message);
  return false;
});
