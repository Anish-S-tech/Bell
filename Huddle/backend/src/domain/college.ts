/**
 * Proving a user belongs to a college: a 6-digit code sent to their college email. Only the
 * college can create addresses at its own domain, so receiving the code proves membership.
 */

/** Lower-case and trim; null when it is not a plausible single email address. */
export function normaliseEmail(raw: string): string | null {
  const e = raw.trim().toLowerCase();
  return /^[a-z0-9._%+'-]+@[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(e) ? e : null;
}

/** Exact domain match against the college's list: sub-domains count only if listed. */
export function emailDomainAllowed(email: string, domains: string[]): boolean {
  const at = email.lastIndexOf('@');
  if (at < 1) return false;
  const domain = email.slice(at + 1);
  return domains.some((d) => d.trim().toLowerCase() === domain);
}

/**
 * Verification lasts until the end of the academic year: 30 June, 23:59 IST. Graduates often
 * keep their college email, so everyone confirms it again once a year.
 */
export function academicYearEnd(now: Date): Date {
  const ist = new Date(now.getTime() + 330 * 60_000);
  let year = ist.getUTCFullYear();
  const end = (y: number) => new Date(Date.UTC(y, 5, 30, 23, 59) - 330 * 60_000);
  if (now > end(year)) year++;
  return end(year);
}

/** r***@kaveri.test: enough for the owner to recognise, without showing the address. */
export function maskEmail(email: string): string {
  const [local, domain] = email.split('@');
  return `${local.slice(0, 1)}***@${domain}`;
}
