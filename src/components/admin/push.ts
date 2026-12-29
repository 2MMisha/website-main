// Web push for the admins: a thin wrapper around the OneSignal Web SDK v16.
// The SDK is loaded only from the admin's settings page, and only when an App ID is saved.

interface Sdk {
  init(o: object): Promise<void>;
  login(externalId: string): Promise<void>;
  User: { PushSubscription: { optedIn?: boolean; optIn(): Promise<void>; optOut(): Promise<void>; addEventListener(e: 'change', f: () => void): void; removeEventListener(e: 'change', f: () => void): void } };
}
declare global {
  interface Window { OneSignalDeferred?: ((sdk: Sdk) => unknown)[] }
}

const SRC = 'https://cdn.onesignal.com/sdks/web/v16/OneSignalSDK.page.js';
const WAIT = 10000;
const NO_SDK = 'Не получилось загрузить OneSignal. Проверьте интернет, выключите блокировщик рекламы для этого сайта и попробуйте снова.';
const NO_ANSWER = 'OneSignal не отвечает. Обновите страницу и попробуйте снова.';

/** Why push cannot work in this browser at all, or '' when it can. */
export function pushBarrier(): '' | 'ios' | 'unsupported' {
  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const home = matchMedia('(display-mode: standalone)').matches || (navigator as { standalone?: boolean }).standalone === true;
  if (ios && !home) return 'ios';
  return 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window ? '' : 'unsupported';
}
export const pushBlocked = () => 'Notification' in window && Notification.permission === 'denied';

/** A promise that never answers must not leave a button spinning. */
function inTime<R>(p: Promise<R>, text: string): Promise<R> {
  return new Promise((ok, no) => {
    const t = setTimeout(() => no(new Error(text)), WAIT);
    p.then((v) => { clearTimeout(t); ok(v); }, (e) => { clearTimeout(t); no(e); });
  });
}

let started: { appId: string; sdk: Promise<Sdk> } | null = null;

/** Loads and starts the SDK, once per page. */
export function pushSdk(appId: string): Promise<Sdk> {
  if (started) return started.appId === appId ? started.sdk : Promise.reject(new Error('App ID изменён. Обновите страницу.'));
  const sdk = new Promise<Sdk>((ok, no) => {
    const script = document.createElement('script');
    // The script never came: forget it, so that the next try starts over.
    const give = () => {
      clearTimeout(timer);
      script.remove();
      if (window.OneSignalDeferred) window.OneSignalDeferred.length = 0;
      started = null;
      no(new Error(NO_SDK));
    };
    const timer = setTimeout(give, WAIT);
    (window.OneSignalDeferred ??= []).push(async (one) => {
      clearTimeout(timer);
      try {
        await inTime(one.init({
          appId,
          serviceWorkerPath: 'push/onesignal/OneSignalSDKWorker.js',
          serviceWorkerParam: { scope: '/push/onesignal/' },
          notifyButton: { enable: false },
          welcomeNotification: { disable: true },
          promptOptions: { slidedown: { prompts: [] } },
          autoResubscribe: true,
        }), NO_ANSWER);
        ok(one);
      } catch (e) {
        // The SDK cannot be started twice on one page: the failure stays until a reload.
        no(new Error(`OneSignal не запустился. Проверьте App ID и адрес сайта в настройках OneSignal, потом обновите страницу. (${e instanceof Error ? e.message : String(e)})`));
      }
    });
    script.src = SRC;
    script.defer = true;
    script.onerror = give;
    document.head.append(script);
  });
  started = { appId, sdk };
  return sdk;
}

/** Call straight from a click: the browser asks for permission only then. false = the person did not allow. */
export async function pushOn(appId: string, userId: string): Promise<boolean> {
  // First, before any waiting: Safari forgets the click after that.
  const permission = Notification.permission === 'default' ? await Notification.requestPermission() : Notification.permission;
  if (permission !== 'granted') return false;
  const one = await pushSdk(appId);
  await inTime(one.login(userId), NO_ANSWER);
  await inTime(one.User.PushSubscription.optIn(), NO_ANSWER);
  return true;
}
export async function pushOff(appId: string): Promise<void> {
  const one = await pushSdk(appId);
  await inTime(one.User.PushSubscription.optOut(), NO_ANSWER);
}
