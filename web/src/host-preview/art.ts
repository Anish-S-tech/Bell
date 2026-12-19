/** Small drawings that say how each way works, so the words do not have to. */
import type { Lane } from './understand';

const bag = (x: number, y: number, c = '#ff5200', s = 1) => `<g transform="translate(${x} ${y}) scale(${s})"><path d="M0 6h16l-1.5 18h-13z" fill="${c}"/><path d="M4 7V4a4 4 0 0 1 8 0v3" fill="none" stroke="${c}" stroke-width="2"/></g>`;
const wheel = (x: number) => `<circle cx="${x}" cy="72" r="9" fill="#3d4152"/><circle cx="${x}" cy="72" r="4" fill="#fff"/>`;
const svg = (b: string) => `<svg viewBox="0 0 120 90" aria-hidden="true">${b}</svg>`;
export const ART: Record<Lane, string> = {
  // One bike stacked with everyone's bags, and the hostel it is going to.
  L2: svg(`<path d="M78 26l18-12 18 12v55H78z" fill="#ffd0b5"/><path d="M90 62h12v19H90z" fill="#c23c00"/><path d="M85 34h8v8h-8zM99 34h8v8h-8zM85 48h8v8h-8zM99 48h8v8h-8z" fill="#fff"/><path d="M2 82h116" stroke="#e9b79c" stroke-width="2"/>${wheel(18)}${wheel(62)}<path d="M18 72l8-18h22l14 18M50 54l-4-14h8" fill="none" stroke="#3d4152" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/>${bag(8, 27)}${bag(26, 27, '#f7a07a')}${bag(17, 5, '#f7a07a')}`),
  // A shelf of bags, one of them yours.
  L1: svg(`<path d="M14 12h92v70H14z" fill="#ffe4d4"/><path d="M14 42h92M14 78h92" stroke="#c98a68" stroke-width="5"/>${bag(22, 15, '#f7a07a')}${bag(50, 15, '#f7a07a')}${bag(78, 15, '#f7a07a')}${bag(22, 51, '#f7a07a')}${bag(47, 47, '#ff5200', 1.2)}${bag(80, 51, '#f7a07a')}`),
  // A table, already laid.
  L3: svg(`<path d="M42 26c0-7 8-6 5-14M60 26c0-7 8-6 5-14M78 26c0-7 8-6 5-14" stroke="#f7a07a" stroke-width="3" fill="none" stroke-linecap="round"/><path d="M28 56a32 24 0 0 1 64 0z" fill="#ff5200"/><circle cx="60" cy="31" r="4" fill="#ff5200"/><path d="M20 56h80v5H20z" fill="#3d4152"/><path d="M8 64h104v7H8z" fill="#ffd0b5"/><path d="M24 71v15M96 71v15" stroke="#e9b79c" stroke-width="5"/>`),
};
const I = {
  phone: '<path d="M8 2h8a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2zm0 3v12h8V5z"/>',
  bike: '<path d="M5 18a3 3 0 1 1 0-6 3 3 0 0 1 0 6zm14 0a3 3 0 1 1 0-6 3 3 0 0 1 0 6zM12.6 6H15l1.5 4.2A4.6 4.6 0 0 1 19 10v1.6a3.4 3.4 0 0 0-3.3 2.4H9.6L7.8 10H4V8.4h4.8l1.7 3.6h3.6l-1-3H12z"/>',
  home: '<path d="M4 21V9l8-6 8 6v12h-6v-6h-4v6z"/>',
  bag: '<path d="M5 8h14l-1.2 13H6.2zM9 8a3 3 0 0 1 6 0h2A5 5 0 0 0 7 8z"/>',
  hand: '<path d="M9 11V4a1.5 1.5 0 0 1 3 0v5h1V5.5a1.5 1.5 0 0 1 3 0V10h.5V8a1.5 1.5 0 0 1 3 0v7a7 7 0 0 1-7 7c-3 0-4.5-1.5-6-4l-3-5a1.5 1.5 0 0 1 2.5-1.600z"/>',
  walk: '<path d="M13 2a2 2 0 1 1 0 4 2 2 0 0 1 0-4zM9 9l4-2 2 4 4 1v2l-5-1-1-1-1 4 3 3v5h-2v-4l-4-3-1 4-4 4-1.5-1.5 3.5-4L9 11l-2 1v3H5v-4z"/>',
  plate: '<path d="M3 16a9 9 0 0 1 8-9V5h2v2a9 9 0 0 1 8 9zM2 18h20v2H2z"/>',
};
const step = (i: string, b: string, s: string) => `<span><i><svg viewBox="0 0 24 24" aria-hidden="true">${i}</svg></i><b>${b}</b><small>${s}</small></span>`;
/** Three pictures: what you do, what happens, what you get. */
export function how(l: Lane, lock: string, ready: string, desk: string) {
  const s = l === 'L2' ? [step(I.phone, lock, 'order by'), step(I.bike, 'One bike', 'for the whole hostel'), step(I.home, ready, `at ${desk.replace(/ desk$/, '')} desk`)]
    : l === 'L1' ? [step(I.phone, lock, 'order by'), step(I.bag, 'Packed', 'with your code on it'), step(I.hand, ready, 'grab it and go')]
      : [step(I.phone, 'Pay now', 'no time to choose'), step(I.walk, '“I\'m leaving”', 'tap it when you go'), step(I.plate, 'Walk in', 'it is hot and ready')];
  return `<div class="how">${s.join('')}</div>`;
}
