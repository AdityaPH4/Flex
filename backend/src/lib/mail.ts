// Email out of the server, through the mailbox in SMTP_* (tech@ph4.in). No SMTP_HOST = nothing is sent.
import nodemailer from "nodemailer";
import { env } from "../env";

const { host, port, user, pass } = env.smtp;
const transport = host ? nodemailer.createTransport({ host, port, secure: port === 465, auth: { user, pass } }) : null;

export async function sendMail(mail: { to: string; cc?: string; replyTo?: string; subject: string; text: string }) {
  await transport?.sendMail({ from: { name: "TREAT", address: user }, ...mail });
}
