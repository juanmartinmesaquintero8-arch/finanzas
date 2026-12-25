'use client';

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { lineText, monthBarLabel, monthName12, paymentDay, type CardMonthPaymentView, type CardMonthsView, type CardMonthView } from '../lib/card-months';
import { formatMoneyCompact, monthName } from '../lib/format';
import { ChipGroup } from './ChipGroup';
import styles from './CardMonths.module.css';
import ui from './ui.module.css';

/** La opción «Todas»: un valor que no puede ser el id de una tarjeta. */
const ALL = '*';

interface Props {
  /** `feeKind` explica un mes sin manejo en las tarjetas que lo cobran solo cuando se usan. */
  cards: { id: string; name: string; feeKind?: string }[];
  /** Tarjeta desde la que se abrió. */
  initialCardId: string;
  today: string;
  /** Calcula los próximos meses: se llama al abrir y al reintentar. */
  load: () => Promise<CardMonthsView>;
  onBack: () => void;
}

type State = { kind: 'loading' } | { kind: 'failed' } | { kind: 'ready'; view: CardMonthsView };

/** Cuánto se calcula pagar de tarjeta cada mes y qué incluye. Solo muestra: no guarda ni cambia nada. */
export function CardMonths({ cards, initialCardId, today, load, onBack }: Props) {
  const [state, setState] = useState<State>({ kind: 'loading' });
  const [scope, setScope] = useState(initialCardId);
  const title = useRef<HTMLHeadingElement>(null);
  const latestLoad = useRef(load);
  latestLoad.current = load;

  // Si hay dos cálculos en vuelo, solo cuenta el último que se pidió, termine cuando termine.
  const request = useRef(0);
  const calculate = useCallback(() => {
    const mine = ++request.current;
    setState({ kind: 'loading' });
    latestLoad.current().then(
      (view) => mine === request.current && setState({ kind: 'ready', view }),
      () => mine === request.current && setState({ kind: 'failed' }),
    );
  }, []);

  useEffect(() => {
    title.current?.focus({ preventScroll: true });
    calculate();
  }, [calculate]);

  const options = [{ value: ALL, label: 'Todas' }, ...cards.map((c) => ({ value: c.id, label: c.name }))];
  return (
    <section className={ui.stack} aria-label="Próximos meses">
      <button type="button" className={styles.back} aria-label="Volver a Tarjetas" onClick={onBack}>
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
          <path d="m15 6-6 6 6 6" />
        </svg>
        Volver
      </button>
      <div className={styles.intro}>
        <h2 ref={title} tabIndex={-1} className={styles.title}>
          Próximos meses
        </h2>
        {cards.length === 1 && <p className={styles.cardName}>{cards[0]!.name}</p>}
        <p className={styles.help}>Es un estimado: no cuenta lo que compres después y los intereses pueden variar unos pesos.</p>
      </div>
      {cards.length > 1 && <ChipGroup label="Tarjeta" options={options} value={scope} onChange={setScope} />}
      {state.kind === 'loading' && <p className={ui.empty}>Calculando…</p>}
      {state.kind === 'failed' && (
        <>
          <p role="alert" className={ui.alert}>
            No pudimos calcular tus próximos meses.
          </p>
          <button type="button" className={ui.buttonGhost} onClick={calculate}>
            Intentar de nuevo
          </button>
        </>
      )}
      {state.kind === 'ready' && <ScopeMonths cards={cards} scope={scope} view={state.view} today={today} />}
    </section>
  );
}

/** 'A', 'A y B' o 'A, B y C'. */
const namesInWords = (names: readonly string[]): string => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} y ${names[names.length - 1]}`);

/** Los meses de una tarjeta o de todas; lo que no se pudo calcular se dice con una nota. */
function ScopeMonths({ cards, scope, view, today }: { cards: Props['cards']; scope: string; view: CardMonthsView; today: string }) {
  const [selected, setSelected] = useState<string | null>(null);
  const all = scope === ALL;
  const failed = cards.filter((c) => view.unchecked.includes(c.id) && (all || c.id === scope)).map((c) => c.name);
  const months = (all ? view.all : view.byCard.get(scope)) ?? [];
  const month = months.find((m) => m.month === selected) ?? months[0];
  const notInSum = failed.length === 1 ? 'no está en esta suma' : 'no están en esta suma';
  return (
    <>
      {failed.length > 0 && <p className={styles.unchecked}>{`No pudimos calcular los próximos meses de ${namesInWords(failed)}${all ? `: ${notInSum}` : ''}.`}</p>}
      {month ? (
        <div className={`${ui.card} ${styles.panel}`}>
          <MonthBars key={scope} months={months} selected={month.month} today={today} onSelect={setSelected} />
          <MonthDetail month={month} cards={cards} grouped={all} today={today} />
        </div>
      ) : (
        failed.length === 0 && <p className={ui.empty}>{all ? 'No tienes pagos pendientes en tus tarjetas.' : 'No tienes pagos pendientes en esta tarjeta.'}</p>
      )}
    </>
  );
}

/**
 * Una barra por mes, en una tira que se desliza si no caben. Es una barra de botones: con el teclado, una sola parada y
 * las flechas, Inicio y Fin para recorrerla (con 72 meses, pasar de uno en uno con Tab no sería usable).
 */
function MonthBars({ months, selected, today, onSelect }: { months: CardMonthView[]; selected: string; today: string; onSelect: (month: string) => void }) {
  const strip = useRef<HTMLDivElement>(null);
  const index = months.findIndex((m) => m.month === selected);

  // Al abrir o cambiar de tarjeta, el mes elegido queda a la vista sin mover el resto de la página.
  useLayoutEffect(() => {
    const bar = strip.current?.children[index] as HTMLElement | undefined;
    if (strip.current && bar) strip.current.scrollLeft = bar.offsetLeft - bar.offsetWidth;
    // Solo al montar: al tocar una barra, la tira no se debe mover.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function handleKey(e: KeyboardEvent) {
    const last = months.length - 1;
    const target = { ArrowLeft: Math.max(index - 1, 0), ArrowRight: Math.min(index + 1, last), Home: 0, End: last }[e.key];
    if (target === undefined) return;
    e.preventDefault();
    onSelect(months[target]!.month);
    (strip.current?.children[target] as HTMLElement | undefined)?.focus();
  }

  return (
    <div ref={strip} role="toolbar" aria-label="Meses" className={styles.bars} onKeyDown={handleKey}>
      {months.map((m, i) => (
        <button
          key={m.month}
          type="button"
          className={styles.bar}
          aria-pressed={i === index}
          aria-label={monthBarLabel(m, today)}
          tabIndex={i === index ? 0 : -1}
          onClick={() => onSelect(m.month)}
        >
          <span className={styles.plot}>
            <span className={styles.fill} data-bar style={{ height: `${m.barPct}%` }} />
          </span>
          <span className={styles.month}>{monthName(m.month).slice(0, 3)}</span>
          <span className={styles.year}>{i === 0 || m.month.endsWith('-01') ? m.month.slice(0, 4) : ''}</span>
        </button>
      ))}
    </div>
  );
}

function MonthDetail({ month, cards, grouped, today }: { month: CardMonthView; cards: Props['cards']; grouped: boolean; today: string }) {
  const name = monthName12(month.month, today);
  const movesFee = (cardId: string) => cards.find((c) => c.id === cardId)?.feeKind === 'ON_MOVEMENT';
  const single = grouped ? undefined : month.payments[0];
  // El año, si hace falta, ya va con el mes.
  const heading = single ? `${name} · pagas hasta el ${paymentDay(single.dueDate, single.dueDate)}` : name;
  if (month.payments.length === 0) {
    return (
      <div className={styles.head}>
        <h3 className={styles.heading}>{heading}</h3>
        <p className={styles.help}>No tienes pagos este mes.</p>
      </div>
    );
  }
  return (
    <>
      <div className={styles.head}>
        <h3 className={styles.heading}>{heading}</h3>
        <p className={styles.total}>{`Más o menos ${formatMoneyCompact(month.total)}`}</p>
        {BigInt(month.overdue) > 0n && <p className={styles.overdue}>{`Incluye lo vencido: ${formatMoneyCompact(month.overdue)}`}</p>}
      </div>
      {single ? (
        <PaymentLines payment={single} label="Qué incluye" today={today} movementFee={movesFee(single.cardId)} />
      ) : (
        month.payments.map((p) => {
          const cardName = cards.find((c) => c.id === p.cardId)?.name ?? 'Tarjeta';
          return (
            <div key={p.cardId} role="group" aria-label={cardName} className={styles.card}>
              <div className={styles.cardHead}>
                <div className={styles.text}>
                  <h4 className={styles.cardTitle}>{cardName}</h4>
                  <p className={styles.help}>{`Pagas hasta el ${paymentDay(p.dueDate, p.dueDate)}`}</p>
                </div>
                <p className={styles.subtotal}>{formatMoneyCompact(p.total)}</p>
              </div>
              <PaymentLines payment={p} label={`Qué incluye ${cardName}`} today={today} movementFee={movesFee(p.cardId)} />
            </div>
          );
        })
      )}
    </>
  );
}

/** Desde cuántas líneas se deja de dibujar lo que no está a la vista. */
const LONG_LIST = 60;

const MOVEMENT_FEE_NOTE = 'El manejo de esta tarjeta solo se cobra los meses en que la usas: aquí no se cuentan compras futuras.';

function PaymentLines({ payment, label, today, movementFee }: { payment: CardMonthPaymentView; label: string; today: string; movementFee: boolean }) {
  return (
    <>
      <ul className={payment.lines.length > LONG_LIST ? `${styles.lines} ${styles.long}` : styles.lines} aria-label={label}>
        {payment.lines.map((line, i) => {
          const { label: what, detail } = lineText(line, payment.dueDate, today);
          return (
            <li key={i} className={styles.line}>
              <span className={styles.text}>
                <span className={styles.what}>{what}</span>
                {detail && <span className={line.overdue ? styles.late : styles.detail}>{detail}</span>}
              </span>
              <span className={styles.amount}>{formatMoneyCompact(line.amount)}</span>
            </li>
          );
        })}
      </ul>
      {BigInt(payment.notInMinimum) > 0n && (
        <p className={styles.help}>{`Este mes suma ${formatMoneyCompact(payment.notInMinimum)} más que el pago mínimo que muestra la tarjeta.`}</p>
      )}
      {movementFee && !payment.lines.some((l) => l.kind === 'FEE') && <p className={styles.help}>{MOVEMENT_FEE_NOTE}</p>}
    </>
  );
}
