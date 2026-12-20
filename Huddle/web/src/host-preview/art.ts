/** Small drawings that say how each way works, so the words do not have to. */
import type { Lane } from './understand';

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
    : l === 'L1' ? [step(I.phone, 'Pay now', 'from class'), step(I.bag, 'Packed', 'with your code on it'), step(I.hand, ready, 'grab it and go')]
      : [step(I.phone, 'Pay now', 'no time to choose'), step(I.walk, '“I\'m leaving”', 'tap it when you go'), step(I.plate, 'Walk in', 'it is hot and ready')];
  return `<div class="how">${s.join('')}</div>`;
}
