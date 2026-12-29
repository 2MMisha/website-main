// Drawing shared by the viewer and the editor.
import type { Lang } from '../../lib/config';
import { SEAT_R, rowLabelPoints } from '../../lib/plan';
import type { L10n, PlanItem, RowsItem, ShapeItem } from '../../lib/types';

export const l10n = (t: L10n | undefined, lang: Lang) => t?.[lang] || t?.ru || t?.en || t?.he || '';

/** Black or white, whichever reads better on this colour. */
export function inkOn(hex: string) {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255 || 0;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.18 ? '#0a0a0a' : '#ffffff';
}

/** Extra turn for text inside an item turned by `rot`, so it is never upside down. */
const flip = (rot: number) => {
  const a = ((rot % 360) + 360) % 360;
  return a > 90 && a <= 270 ? 180 : 0;
};

/** Lines of text centred in a w × h box, as large as fits; turned along tall boxes. */
function BoxText({ w, h, rot, lines, fill, max = 34 }: { w: number; h: number; rot: number; lines: string[]; fill: string; max?: number }) {
  const shown = lines.filter(Boolean);
  if (!shown.length) return null;
  const tall = h > w * 1.6;
  const [along, across] = tall ? [h, w] : [w, h];
  const size = Math.max(7, Math.min(max, (along - 8) / (Math.max(...shown.map((s) => s.length)) * 0.72), across / (shown.length * 1.45)));
  return (
    <g transform={`rotate(${tall ? flip(rot - 90) - 90 : flip(rot)})`}>
      {shown.map((s, i) => (
        <text key={i} class={i ? 'pl-text pl-note' : 'pl-text'} y={(i - (shown.length - 1) / 2) * size * 1.25} font-size={i ? size * 0.75 : size} fill={fill}>{s}</text>
      ))}
    </g>
  );
}

/** The outline (part 0) or another line of a shape, as an SVG path around the item's centre. */
export const shapePath = (it: ShapeItem, part = 0) =>
  (it.paths[part] ?? []).map(([x, y], i) => `${i ? 'L' : 'M'}${(x * it.w) / 1000} ${(y * it.h) / 1000}`).join('') + (part || it.look === 'line' ? '' : 'Z');

/** A table top, standing zone or decoration. Rows have no shape of their own. */
export function ItemShape({ it, color, lang, lines }: { it: PlanItem; color: string; lang: Lang; lines?: string[] }) {
  if (it.type === 'rows') return null;
  const box = { x: -it.w / 2, y: -it.h / 2, width: it.w, height: it.h };
  let body;
  if (it.type === 'table') {
    const h = it.shape === 'round' ? it.w : it.h;
    body = (
      <>
        {it.shape === 'round' ? <circle r={it.w / 2} class="pl-table" stroke={color} /> : <rect {...box} class="pl-table" stroke={color} />}
        <BoxText w={it.w * 0.8} h={h * 0.8} rot={it.rot} lines={[it.label]} fill="#f3f1ea" max={24} />
      </>
    );
  } else if (it.type === 'standing') {
    body = (
      <>
        <rect {...box} fill={color} class="pl-area" />
        <BoxText w={it.w} h={it.h} rot={it.rot} lines={lines ?? []} fill={inkOn(color)} max={44} />
      </>
    );
  } else if (it.type === 'shape') {
    body = (
      <>
        {it.paths.map((_, i) => <path key={i} d={shapePath(it, i)} class={i ? 'pl-inner' : `pl-shape pl-look-${it.look}`} />)}
        <g transform={`translate(${((it.at?.[0] ?? 0) * it.w) / 1000} ${((it.at?.[1] ?? 0) * it.h) / 1000})`}>
          <BoxText w={it.w} h={it.h} rot={it.rot} lines={[l10n(it.label, lang)]} fill={it.look === 'stage' || it.look === 'light' ? '#0a0a0a' : '#f3f1ea'} max={it.look === 'stage' ? 60 : 30} />
        </g>
      </>
    );
  } else {
    const name = l10n(it.label, lang);
    body = (
      <>
        {it.type !== 'text' && <rect {...box} class={`pl-decor pl-${it.type}`} />}
        {it.type === 'text' && <rect {...box} fill="transparent" />}
        <BoxText w={it.w} h={it.h} rot={it.rot} lines={[name]} fill={it.type === 'stage' ? '#0a0a0a' : '#f3f1ea'} max={it.type === 'text' ? 80 : 32} />
      </>
    );
  }
  return <g transform={`translate(${it.x} ${it.y}) rotate(${it.rot})`}>{body}</g>;
}

export function RowLabels({ it }: { it: RowsItem }) {
  return (
    <g class="pl-rowlabels" aria-hidden="true">
      {rowLabelPoints(it).map((p, i) => <text key={i} class="pl-text" x={p.x} y={p.y} font-size="20">{p.label}</text>)}
    </g>
  );
}

export function SeatDot({ x, y, state, color, num }: { x: number; y: number; state: 'free' | 'busy' | 'picked' | 'off'; color: string; num: string }) {
  if (state === 'busy') return <circle class="pl-busy" cx={x} cy={y} r={SEAT_R / 2} />;
  if (state === 'off') {
    return (
      <>
        <circle class="pl-off" cx={x} cy={y} r={SEAT_R - 2} />
        <path class="pl-off" d={`M${x - 5} ${y - 5}l10 10M${x + 5} ${y - 5}l-10 10`} />
      </>
    );
  }
  if (state === 'picked') {
    return (
      <>
        <circle class="pl-picked" cx={x} cy={y} r={SEAT_R + 2} />
        <path class="pl-check" d={`M${x - 7} ${y}l5 5l9 -10`} />
      </>
    );
  }
  return (
    <>
      <circle cx={x} cy={y} r={SEAT_R} fill={color} />
      <text class="pl-text pl-num" x={x} y={y} font-size="12" fill={inkOn(color)}>{num}</text>
    </>
  );
}
