// "Print 58 mm": prints at once when this device already knows its printer, otherwise asks how it is connected.
import { useEffect, useRef, useState } from 'preact/hooks';
import type { Lang } from '../../lib/config';
import { PrintError, inApp, printTickets, savedWay, ways, type Way } from './printer';
import './print.css';

const RU = {
  print: 'Печать билета', printAll: (n: number) => `Печать билетов: ${n}`, busy: 'Печатаем…', sent: 'Отправлено на принтер',
  other: 'Другой принтер', title: 'Как подключён принтер?', hint: 'Бумага 58 мм. Выбор запомнится на этом устройстве.',
  way: { usb: 'Кабель USB', bluetooth: 'Bluetooth', window: 'Обычное окно печати', app: 'Bluetooth' },
  close: 'Закрыть', oldApp: 'Чтобы печатать, установите новую версию приложения 2M Staff (1.1).',
  why: {
    cancel: 'Принтер не выбран.', denied: 'Телефон не разрешил Bluetooth. Разрешите его приложению в настройках телефона.',
    off: 'Bluetooth выключен. Включите его и попробуйте ещё раз.', none: 'Нет подключённых принтеров. Включите принтер и добавьте его в настройках Bluetooth телефона.',
    failed: 'Принтер не ответил. Проверьте, что он включён и рядом, и попробуйте ещё раз.', busy: 'Уже печатаем, подождите.',
    data: 'Не получилось загрузить билет. Проверьте интернет: возможно, билет отменён.',
  },
};
const TEXT: Record<Lang, typeof RU> = {
  ru: RU,
  he: {
    print: 'הדפסת כרטיס', printAll: (n) => `הדפסת כרטיסים: ${n}`, busy: 'מדפיסים…', sent: 'נשלח למדפסת',
    other: 'מדפסת אחרת', title: 'איך המדפסת מחוברת?', hint: 'נייר 58 מ״מ. הבחירה תישמר במכשיר הזה.',
    way: { usb: 'כבל USB', bluetooth: 'בלוטות׳', window: 'חלון הדפסה רגיל', app: 'בלוטות׳' },
    close: 'סגירה', oldApp: 'כדי להדפיס, התקינו את הגרסה החדשה של אפליקציית 2M Staff (1.1).',
    why: {
      cancel: 'לא נבחרה מדפסת.', denied: 'הטלפון לא אישר בלוטות׳. אשרו אותו לאפליקציה בהגדרות הטלפון.',
      off: 'הבלוטות׳ כבוי. הפעילו אותו ונסו שוב.', none: 'אין מדפסת מחוברת. הדליקו את המדפסת והוסיפו אותה בהגדרות הבלוטות׳ של הטלפון.',
      failed: 'המדפסת לא הגיבה. ודאו שהיא דולקת וקרובה, ונסו שוב.', busy: 'כבר מדפיסים, רק רגע.',
      data: 'לא הצלחנו לטעון את הכרטיס. בדקו את האינטרנט: ייתכן שהכרטיס בוטל.',
    },
  },
  en: {
    print: 'Print ticket', printAll: (n) => `Print tickets: ${n}`, busy: 'Printing…', sent: 'Sent to the printer',
    other: 'Another printer', title: 'How is the printer connected?', hint: '58 mm paper. This device will remember the choice.',
    way: { usb: 'USB cable', bluetooth: 'Bluetooth', window: 'Usual print window', app: 'Bluetooth' },
    close: 'Close', oldApp: 'To print, install the new version of the 2M Staff app (1.1).',
    why: {
      cancel: 'No printer was chosen.', denied: 'The phone did not allow Bluetooth. Allow it for the app in the phone settings.',
      off: 'Bluetooth is off. Turn it on and try again.', none: 'No printer is connected. Turn the printer on and add it in the phone’s Bluetooth settings.',
      failed: 'The printer did not answer. Check that it is on and close by, then try again.', busy: 'Already printing, please wait.',
      data: 'The ticket could not be loaded. Check the internet: the ticket may be cancelled.',
    },
  },
};

interface Props { token: string; ticket?: string; count?: number; lang: Lang; cls: string; btn: string; label?: string }

/** `cls` = the look of the button itself, `btn` = of the buttons in the question, both from the page around. */
export function PrintButton({ token, ticket, count = 1, lang, cls, btn, label }: Props) {
  const t = TEXT[lang];
  const [state, setState] = useState<'' | 'busy' | 'sent' | 'ask'>('');
  const [error, setError] = useState('');
  const box = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = box.current;
    if (state === 'ask' && d && !d.open) d.showModal();
  }, [state]);

  const go = async (way: Way, choose: boolean) => {
    setState('busy');
    setError('');
    try {
      await printTickets(token, ticket, way, choose);
      setState('sent');
    } catch (e) {
      setError(t.why[(e as PrintError).why] ?? t.why.failed);
      setState('ask');
    }
  };
  const start = () => {
    const way = savedWay();
    if (way) return void go(way, false);
    setError(!ways().length && inApp() ? t.oldApp : '');
    setState('ask');
  };

  return (
    <>
      <button type="button" class={cls} disabled={state === 'busy'} onClick={start}>
        {state === 'busy' ? t.busy : state === 'sent' ? `✓ ${t.sent}` : label ?? (count > 1 ? t.printAll(count) : t.print)}
      </button>
      {state === 'ask' && (
        <dialog ref={box} class="pr-box" dir={lang === 'he' ? 'rtl' : 'ltr'} aria-label={t.title} onCancel={(e) => { e.preventDefault(); e.stopPropagation(); setState(''); }}>
          {error && <p class="pr-error" role="alert">{error}</p>}
          {ways().length > 0 && <>
            <h2>{t.title}</h2>
            {ways().map((k) => <button type="button" class={btn} key={k} onClick={() => void go(k, k !== 'app')}>{t.way[k]}</button>)}
            {ways()[0] === 'app' && <button type="button" class={btn} onClick={() => void go('app', true)}>{t.other}</button>}
            <p class="pr-hint">{t.hint}</p>
          </>}
          <button type="button" class={btn} onClick={() => setState('')}>{t.close}</button>
        </dialog>
      )}
      {state === 'sent' && ways().length > 0 && <button type="button" class="pr-other" onClick={() => { setError(''); setState('ask'); }}>{t.other}</button>}
    </>
  );
}
