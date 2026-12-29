// Gets the tickets to the printer: a USB cable, Bluetooth, the Android app's own Bluetooth, or the system's print window.
import { orderByToken } from '../../lib/api';
import { SAMPLE, sampleOrder } from './sample';
import { DOTS, escpos, ticketCanvases } from './ticket58';

export type Way = 'usb' | 'bluetooth' | 'window' | 'app';
/** Why nothing was printed. 'cancel' = the person closed the question about the printer. */
export type Trouble = 'cancel' | 'denied' | 'off' | 'none' | 'failed' | 'busy' | 'data';
export class PrintError extends Error {
  constructor(public why: Trouble) { super(why); }
}

const KEY = '2m-printer';
const read = (): Way | null => { try { return localStorage.getItem(KEY) as Way | null; } catch { return null; } };
const keep = (w: Way) => { try { localStorage.setItem(KEY, w); } catch { /* asked again next time */ } };

/** The Android app 1.1 and later puts this into the page, see android/. */
interface AppBridge { print(id: string, base64: string, choose: boolean): void }
const w = window as unknown as { TwoMPrinter?: AppBridge; __2mPrinted?: (id: string, result: string) => void };
const nav = navigator as unknown as { usb?: any; serial?: any };
export const inApp = () => navigator.userAgent.includes('2MStaffApp');

/** The ways this device can print, the best first. Empty = the app is too old. */
export function ways(): Way[] {
  if (w.TwoMPrinter) return ['app'];
  if (inApp()) return [];
  return [...(nav.serial ? ['bluetooth' as const] : []), ...(nav.usb ? ['usb' as const] : []), 'window'];
}
/** The way that worked last time on this device. */
export function savedWay(): Way | null {
  const list = ways();
  if (list[0] === 'app') return 'app';
  const last = read();
  return last && list.includes(last) ? last : null;
}

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
function* parts(bytes: Uint8Array, size: number) {
  for (let at = 0; at < bytes.length; at += size) yield bytes.subarray(at, at + size);
}

/** Finds the device first: browsers allow the question only right after a touch. */
async function device(api: any, all: 'getDevices' | 'getPorts', ask: () => Promise<any>, choose: boolean) {
  const known: any[] = await api[all]();
  if (known.length && !choose) return known[0];
  let picked: any;
  try {
    picked = await ask();
  } catch (e) {
    throw new PrintError((e as Error).name === 'NotFoundError' ? 'cancel' : 'failed');
  }
  for (const old of known) if (old !== picked) await old.forget?.();
  return picked;
}

async function usb(tickets: Promise<HTMLCanvasElement[]>, choose: boolean) {
  const dev = await device(nav.usb, 'getDevices', () => nav.usb.requestDevice({ filters: [{ classCode: 7 }] }), choose);
  const bytes = escpos(await tickets);
  await dev.open();
  try {
    if (!dev.configuration) await dev.selectConfiguration(1);
    const list: any[] = dev.configuration.interfaces;
    const face = list.find((i) => i.alternate.interfaceClass === 7) ?? list[0];
    await dev.claimInterface(face.interfaceNumber);
    const out = face.alternate.endpoints.find((e: any) => e.direction === 'out');
    for (const p of parts(bytes, 4096)) await dev.transferOut(out.endpointNumber, p);
    await dev.releaseInterface(face.interfaceNumber);
  } finally {
    await dev.close().catch(() => {});
  }
}

async function bluetooth(tickets: Promise<HTMLCanvasElement[]>, choose: boolean) {
  const port = await device(nav.serial, 'getPorts', () => nav.serial.requestPort(), choose);
  const bytes = escpos(await tickets);
  await port.open({ baudRate: 9600 });
  try {
    const out = port.writable.getWriter();
    for (const p of parts(bytes, 512)) { await out.write(p); await pause(30); } // small pieces, or the printer drops lines
    await out.close(); // waits until everything has left
    await pause(300);
  } finally {
    await port.close().catch(() => {});
  }
}

function app(tickets: Promise<HTMLCanvasElement[]>, choose: boolean): Promise<void> {
  return tickets.then((list) => new Promise((resolve, reject) => {
    const bytes = escpos(list);
    let text = '';
    for (const p of parts(bytes, 8192)) text += String.fromCharCode(...p);
    const id = String(Date.now());
    w.__2mPrinted = (got, result) => {
      if (got === id) result === 'ok' ? resolve() : reject(new PrintError(result as Trouble));
    };
    w.TwoMPrinter!.print(id, btoa(text), choose);
  }));
}

/** The browser's print window, one ticket per page of 58 mm. */
async function printWindow(tickets: Promise<HTMLCanvasElement[]>) {
  const list = await tickets;
  const mm = (dots: number) => Math.ceil(dots / 8);
  const frame = document.createElement('iframe');
  frame.style.cssText = 'position:fixed;width:0;height:0;border:0;inset:auto 0 0 auto';
  document.body.append(frame);
  const d = frame.contentDocument!;
  d.head.innerHTML = `<style>@page{size:58mm ${mm(Math.max(...list.map((c) => c.height))) + 20}mm;margin:0}
    body{margin:0}img{display:block;width:${DOTS / 8}mm;margin:3mm auto 0;break-after:page;image-rendering:pixelated}img:last-child{break-after:auto}</style>`;
  await Promise.all(list.map((c) => {
    const img = d.createElement('img');
    img.src = c.toDataURL();
    d.body.append(img);
    return img.decode();
  }));
  frame.contentWindow!.addEventListener('afterprint', () => setTimeout(() => frame.remove(), 1000));
  frame.contentWindow!.print();
}

let busy = false;
/** Prints every valid ticket of the order (or one). The order is read again, so "paid" on paper is true now. */
export async function printTickets(token: string, only: string | undefined, way: Way, choose = false): Promise<void> {
  if (busy) throw new PrintError('busy');
  busy = true;
  try {
    const tickets = (token === SAMPLE ? Promise.resolve(sampleOrder) : orderByToken(token)).then(async (o) => {
      const list = o && o.status === 'active' ? await ticketCanvases(o, only) : [];
      if (!list.length) throw new PrintError('data');
      return list;
    }, () => { throw new PrintError('data'); });
    tickets.catch(() => {}); // told below, even when the printer question fails first
    if (way === 'usb') await usb(tickets, choose);
    else if (way === 'bluetooth') await bluetooth(tickets, choose);
    else if (way === 'app') await app(tickets, choose);
    else await printWindow(tickets);
    keep(way);
  } catch (e) {
    if (e instanceof PrintError) throw e;
    console.warn('printer:', e);
    throw new PrintError('failed');
  } finally {
    busy = false;
  }
}
