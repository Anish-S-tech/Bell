/**
 * Development conveniences (the fixed OTP, mock payments, a fallback JWT secret) switch on
 * only when NODE_ENV says so explicitly. A server started with NODE_ENV unset, misspelt or
 * set to anything else (staging, production…) gets production behaviour.
 */
export function isDevelopment(): boolean {
  return process.env.NODE_ENV === 'development' || process.env.NODE_ENV === 'test';
}

/** The fixed login code for development, or null when real codes must be sent by SMS. */
export function devOtp(): string | null {
  return isDevelopment() ? '123456' : null;
}
