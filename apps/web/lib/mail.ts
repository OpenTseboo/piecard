import nodemailer from 'nodemailer';

// Without SMTP_URL (dev) the mail goes to the server log, links included.
export async function sendMail(to: string, subject: string, text: string) {
  if (!process.env.SMTP_URL) return console.log(`\n[mail] to: ${to}\nsubject: ${subject}\n\n${text}\n`);
  await nodemailer.createTransport(process.env.SMTP_URL).sendMail({ from: process.env.MAIL_FROM, to, subject, text });
}
