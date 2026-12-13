// Особые медальки: не за шахматы, а за жизнь. Видны и выдаются только Руслану.

// Хэш его Telegram id: сам id в публичный код не кладём
const OWNER = '4171a0ef11a48a9bb91e486058c08dcd84e1fefb6286a5607ccdd164da7f18aa';

export async function isOwner(tg) {
  if (localStorage.getItem('chess_gift_test') === '1') return true; // проверка в браузере
  const id = tg?.initDataUnsafe?.user?.id;
  if (!id || !crypto?.subtle) return false;
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(id)));
  const hex = [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
  return hex === OWNER;
}

export const SPECIAL_IDS = ['shawarma', 'park'];

// Конфетти при выдаче
export const SPECIAL_CONFETTI = {
  shawarma: { colors: ['#FAC775', '#EF9F27', '#E24B4A', '#97C459'] },
  park: { colors: ['#ED93B1', '#D4537E', '#97C459'], hearts: true },
};

let uid = 0;
const ribbon = (a, b) => `<path d="M70 150 L52 212 L72 200 L86 214 L96 156Z" fill="${a}"/><path d="M130 150 L148 212 L128 200 L114 214 L104 156Z" fill="${b}"/>`;
const coin = (dark, light, face) => `<circle cx="100" cy="96" r="80" fill="${dark}"/>
<circle cx="100" cy="96" r="76" fill="none" stroke="${light}" stroke-width="9" stroke-dasharray="7 5"/>
<circle cx="100" cy="96" r="66" fill="${face}"/>`;
const banner = (fill, edge, text, size) => `<path d="M34 140 L166 140 L158 160 L166 178 L34 178 L42 160Z" fill="${fill}"/>
<path d="M34 140 L46 140 L46 178 L34 178 L42 160Z" fill="${edge}"/><path d="M166 140 L154 140 L154 178 L166 178 L158 160Z" fill="${edge}"/>
<text x="100" y="${size > 16 ? 166 : 165}" text-anchor="middle" fill="#fff" font-size="${size}" font-weight="700" font-family="system-ui,sans-serif" letter-spacing="1">${text}</text>`;
const star = (x, y, s, c) => `<path transform="translate(${x} ${y}) scale(${s})" d="M0 -8 l3 5 5 3 -5 3 -3 5 -3 -5 -5 -3 5 -3z" fill="${c}"/>`;
const shine = '<rect class="sp-shine" x="70" y="20" width="22" height="160" fill="#fff" opacity=".33" transform="skewX(-20)"/>';

const ART = {
  shawarma: (id) => `${ribbon('#E24B4A', '#A32D2D')}${coin('#BA7517', '#EF9F27', '#FAEEDA')}
<circle cx="100" cy="96" r="60" fill="none" stroke="#FAC775" stroke-width="2" stroke-dasharray="2 5"/>
<clipPath id="${id}"><circle cx="100" cy="96" r="66"/></clipPath>
<g clip-path="url(#${id})"><g transform="rotate(-28 100 100)">
<rect x="74" y="54" width="52" height="96" rx="24" fill="#E8C48A"/>
<rect x="74" y="104" width="52" height="46" rx="8" fill="#fff"/>
<path d="M74 112 h52 M74 122 h52 M74 132 h52" stroke="#E24B4A" stroke-width="3"/>
<path d="M82 70 l8 6 M94 64 l8 6 M106 70 l8 6 M84 86 l8 6 M100 84 l8 6" stroke="#BA7517" stroke-width="3" stroke-linecap="round"/>
<ellipse cx="100" cy="56" rx="26" ry="11" fill="#993C1D"/>
<circle cx="88" cy="52" r="6" fill="#639922"/><circle cx="110" cy="50" r="6" fill="#97C459"/><circle cx="100" cy="47" r="5" fill="#E24B4A"/><circle cx="117" cy="56" r="4" fill="#E24B4A"/>
<path d="M76 56 q24 8 48 0 l0 6 q-6 4 -8 16 q-3 -12 -8 -10 q-4 14 -8 2 q-5 -8 -10 6 q-3 -12 -14 -14z" fill="#FAC775"/>
<path class="sp-drip" d="M96 66 q3 0 3 10 q0 6 -3 6 q-3 0 -3 -6 q0 -10 3 -10z" fill="#EF9F27"/>
</g>${shine}</g>
${banner('#E24B4A', '#A32D2D', 'XL', 20)}${star(44, 48, 1, '#FAC775')}${star(164, 36, 0.75, '#FAC775')}`,

  park: (id) => `${ribbon('#639922', '#3B6D11')}${coin('#993556', '#ED93B1', '#FBEAF0')}
<clipPath id="${id}"><circle cx="100" cy="96" r="66"/></clipPath>
<g clip-path="url(#${id})">
<rect x="30" y="30" width="140" height="70" fill="#F5C4B3"/><rect x="30" y="30" width="140" height="34" fill="#F4C0D1"/>
<circle cx="130" cy="98" r="22" fill="#FAC775"/>
<ellipse cx="70" cy="128" rx="90" ry="40" fill="#97C459"/><ellipse cx="150" cy="136" rx="70" ry="36" fill="#639922"/>
<rect x="56" y="70" width="7" height="44" fill="#854F0B"/>
<circle cx="59" cy="62" r="18" fill="#3B6D11"/><circle cx="46" cy="72" r="13" fill="#639922"/><circle cx="72" cy="72" r="13" fill="#639922"/>
<rect x="84" y="108" width="50" height="5" rx="2" fill="#854F0B"/>
<rect x="84" y="98" width="50" height="4" rx="2" fill="#BA7517"/><rect x="84" y="92" width="50" height="4" rx="2" fill="#BA7517"/>
<rect x="88" y="113" width="4" height="10" fill="#633806"/><rect x="126" y="113" width="4" height="10" fill="#633806"/>
<path class="sp-heart" d="M109 60 c-6 -10 -20 -4 -14 6 l14 13 14 -13 c6 -10 -8 -16 -14 -6z" fill="#D4537E"/>
<path class="sp-heart" style="animation-delay:.5s" d="M140 46 c-3 -5 -10 -2 -7 3 l7 7 7 -7 c3 -5 -4 -8 -7 -3z" fill="#ED93B1"/>
<path class="sp-heart" style="animation-delay:.9s" d="M86 42 c-2 -4 -8 -1 -5 2 l5 5 5 -5 c3 -3 -3 -6 -5 -2z" fill="#ED93B1"/>
${shine}</g>
${banner('#D4537E', '#993556', 'в парке', 15)}${star(164, 44, 1, '#fff')}${star(40, 36, 0.75, '#FAC775')}`,
};

// SVG медальки; у каждой копии свой id обрезки, иначе картинка ломается в скрытых экранах
export function specialArt(key) {
  const id = `sp${key}${++uid}`;
  return `<svg viewBox="22 12 156 204" aria-hidden="true">${ART[key](id)}</svg>`;
}
