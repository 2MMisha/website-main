// Method, then one confirmation with the exact sum. Used at the door and at the desk.
import { useState } from 'preact/hooks';
import { money } from '../../lib/format';
import type { PayMethod } from '../../lib/types';
import type { Texts } from './texts';

export const METHODS: PayMethod[] = ['cash', 'bit', 'transfer', 'card'];

export function PaySheet(p: { t: Texts; sum: number; onPay: (m: PayMethod) => void; onBack: () => void }) {
  const { t } = p;
  const [method, setMethod] = useState<PayMethod | null>(null);
  return (
    <div class="st-pay">
      <p class="st-pay-sum">{money(p.sum)}</p>
      {!method ? (
        <>
          <p class="st-label">{t.chooseMethod}</p>
          <div class="st-grid2">
            {METHODS.map((m) => (
              <button type="button" class="st-btn" key={m} onClick={() => setMethod(m)}>{t.method[m]}</button>
            ))}
          </div>
          <button type="button" class="st-btn st-ghost" onClick={p.onBack}>{t.back}</button>
        </>
      ) : (
        <>
          <p class="st-question">{t.confirmQuestion}</p>
          <button type="button" class="st-btn st-main st-confirm" onClick={(e) => { (e.currentTarget as HTMLButtonElement).disabled = true; p.onPay(method); }}>
            {t.confirmPay(money(p.sum), t.method[method])}
          </button>
          <button type="button" class="st-btn st-ghost" onClick={() => setMethod(null)}>{t.back}</button>
        </>
      )}
    </div>
  );
}
