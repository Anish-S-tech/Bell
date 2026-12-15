import { Injectable, Logger } from '@nestjs/common';
import { isDevelopment } from './env';
import { unavailable } from './errors';
import { maskEmail } from '../domain/college';

/**
 * Sends the college-email verification code. In development nothing is sent: the code is
 * always 123456 and the API returns it. A real provider (SES, Postmark, Resend) is not
 * connected yet; outside development sending fails clearly instead of pretending.
 * Before a pilot: connect a provider, set up SPF, DKIM and DMARC for the sending domain, and
 * test delivery into the pilot college's real inboxes (college mail filters are strict).
 */
@Injectable()
export class EmailService {
  private log = new Logger('Email');

  /** The fixed development code, or null when a real code must be emailed. */
  devCode(): string | null {
    return isDevelopment() ? '123456' : null;
  }

  async sendCode(to: string, code: string, collegeName: string): Promise<void> {
    if (isDevelopment()) {
      this.log.log(`(dev) would email a code to ${maskEmail(to)} for ${collegeName}`);
      return;
    }
    void code;
    throw unavailable('email_unavailable', 'Email codes are not available yet. Ask your college for the Bell college code.');
  }
}
