/** Swiggy's payment page, and paying for a Huddle order through it. */
import { api, arch, esc, NAME, rupees, screen, wait } from './core';
import { dismiss } from './shell';

/** Swiggy's payment page. Huddle orders: Swiggy Pay takes the money and tells Huddle (signed). */
export function paySheet(title: string, amountPaise: number, methods: { id: string; name: string; sub?: string; kind?: string }[], bag = '') {
  const sheet = document.createElement('div');
  sheet.className = 'sheet';
  sheet.innerHTML = `<div class="sheet-c"><div class="pay-h"><b>Swiggy Pay</b><small>${rupees(amountPaise)} · ${esc(title)}</small></div>${bag}
    ${methods.map((m, i) => `<label class="pm"><span class="pm-ic ${m.id === 'UPI' || m.kind?.startsWith('upi') ? 'upi' : 'sm'}">${m.id === 'UPI' || m.kind?.startsWith('upi') ? 'UPI' : m.kind === 'cash' ? '₹' : 'S'}</span><span><b>${esc(m.name)}</b>${m.sub ? `<small>${esc(m.sub)}</small>` : ''}</span><input type="radio" name="pm" value="${esc(m.id)}" ${i ? '' : 'checked'}></label>`).join('')}
    <button class="pay-go">Pay ${rupees(amountPaise)}</button><button class="pay-x">Cancel</button></div>`;
  screen.appendChild(sheet);
  return {
    sheet,
    chosen: new Promise<string | null>((res) => {
      (sheet.querySelector('.pay-go') as HTMLButtonElement).onclick = () => res((sheet.querySelector('input[name=pm]:checked') as HTMLInputElement).value);
      (sheet.querySelector('.pay-x') as HTMLButtonElement).onclick = () => { dismiss(sheet); res(null); };
      sheet.onclick = (e) => { if (e.target === sheet) { dismiss(sheet); res(null); } };
    }),
    state(html: string) { sheet.querySelector('.sheet-c')!.innerHTML = `<div class="pay-state">${html}</div>`; },
  };
}

export interface Payment { providerOrderId: string; amountPaise: number; checkout: { checkoutId?: string } }
/** Swiggy Pay takes the money and tells Huddle (signed). Nothing to pay: credit covered it. */
export async function settle(p: Payment | null) {
  if (p && p.amountPaise > 0) await api(`/payments/mock/${encodeURIComponent(p.checkout.checkoutId ?? p.providerOrderId)}/succeed`, 'POST', {});
  arch.flow(['app-pay', 'pay-api'], 'Swiggy Pay → Huddle', 'Payment confirmed to Huddle (signed)');
}
export async function checkout(title: string, amountPaise: number, place: () => Promise<{ payment: Payment | null; after: () => void }>, doneText: string, bag = '') {
  if (screen.querySelector('.sheet')) return; // already open: a second tap does nothing
  const s = paySheet(title, amountPaise, amountPaise ? [{ id: 'UPI', name: 'UPI · student@okbank', sub: 'Pay with any UPI app' }, { id: 'SM', name: 'Swiggy Money' }] : [{ id: 'SM', name: `${NAME} credit`, sub: 'Covers this order' }], bag);
  if (!(await s.chosen)) return;
  s.state(`<span class="spin"></span><b>Paying ${rupees(amountPaise)}</b><small>Swiggy Pay</small>`);
  try {
    const { payment, after } = await place();
    await wait(250);
    await settle(payment);
    s.state(`<span class="tick">✓</span><b>Paid</b><small>${esc(doneText)}</small>`);
    await wait(750);
    dismiss(s.sheet);
    after();
  } catch (e) {
    s.state(`<span class="tick bad">!</span><b>Couldn't pay</b><small>${esc((e as Error).message)}</small>`);
    await wait(2400); dismiss(s.sheet);
  }
}
