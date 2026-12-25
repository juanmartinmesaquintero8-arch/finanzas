'use client';

import dynamic from 'next/dynamic';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { CardMonthsView } from '../lib/card-months';
import type { CardsApi } from '../lib/cards';
import type { CutChangeApi } from '../lib/cut-change';
import { formatDueDate, formatMoneyCompact, formatMonthLong } from '../lib/format';
import type { Account, CardView, NextInstallmentView, PurchaseView } from '../lib/types';
import { useBackToClose } from '../lib/use-back-to-close';
import { ConfirmPanel, FeeAwareConfirmPanel } from './CardPanels';
import { CardStatement } from './CardStatement';
import { PaymentReminder } from './PaymentReminder';
import styles from './CreditCards.module.css';
import ui from './ui.module.css';

// Carga diferida: los formularios sólo se descargan cuando el usuario los abre.
const loading = () => <p className={ui.empty}>Cargando…</p>;
const CardForm = dynamic(() => import('./CardForm').then((m) => m.CardForm), { loading });
const CardEditor = dynamic(() => import('./CardEditor').then((m) => m.CardEditor), { loading });
const PurchaseForm = dynamic(() => import('./PurchaseForm').then((m) => m.PurchaseForm), { loading });
const CardPaymentForm = dynamic(() => import('./CardPaymentForm').then((m) => m.CardPaymentForm), { loading });
const CardMonths = dynamic(() => import('./CardMonths').then((m) => m.CardMonths), { loading });
const StatementAdjustForm = dynamic(() => import('./StatementAdjustForm').then((m) => m.StatementAdjustForm), { loading });

interface Props {
  cards: CardView[];
  accounts: Account[];
  today: string;
  /** Con `cutChangePreview`, cambiar el corte de una tarjeta con pagos se confirma antes de guardar. */
  api: CardsApi & Partial<CutChangeApi>;
  /** Descarga el recordatorio de pago de una tarjeta; sin esto, el botón no aparece. */
  onRemindPayment?: (card: CardView) => void;
  /** Calcula cuánto se pagará cada mes; solo se llama al abrir «Próximos meses». Sin esto, el botón no aparece. */
  loadMonths?: () => Promise<CardMonthsView>;
  /** Abre directo en «Pagar tarjeta» de esta tarjeta, si hoy tiene algo que pagar. Solo cuenta al abrir la pantalla. */
  initialPayCardId?: string;
}

type Mode =
  | { kind: 'list' }
  | { kind: 'newCard' }
  | { kind: 'editCard'; card: CardView }
  | { kind: 'addPurchase'; cardId: string }
  | { kind: 'editPurchase'; purchase: PurchaseView }
  | { kind: 'payCard'; card: CardView }
  | { kind: 'months'; cardId: string }
  | { kind: 'adjustPurchase'; card: CardView; purchase: PurchaseView };

/** El botón «Próximos meses» de una tarjeta, para devolverle el foco al volver. */
const monthsButtonId = (cardId: string): string => `proximos-meses-${cardId}`;

/** Pantalla de tarjetas: una por tarjeta, y cada acción se confirma ahí mismo. Sólo presentación. */
export function CardsScreen({ cards, accounts, today, api, onRemindPayment, loadMonths, initialPayCardId }: Props) {
  const [mode, setModeState] = useState<Mode>(() => {
    const card = cards.find((c) => c.id === initialPayCardId && c.payable);
    return card ? { kind: 'payCard', card } : { kind: 'list' };
  });
  const [notice, setNotice] = useState<string | null>(null);
  const formTop = useRef<HTMLDivElement>(null);
  const setMode = (next: Mode) => {
    setNotice(null);
    setModeState(next);
  };
  const toList = () => setModeState({ kind: 'list' });
  const toListWith = (message?: string) => {
    setNotice(message ?? null);
    toList();
  };

  // Al abrir un formulario desde abajo en la lista, se empieza a llenar desde su primer campo.
  useEffect(() => {
    if (mode.kind !== 'list') formTop.current?.scrollIntoView?.({ block: 'start' });
  }, [mode.kind]);

  // «Próximos meses» solo se mira: al volver, la lista queda donde estaba.
  const leftAt = useRef<{ scrollY: number; cardId: string } | null>(null);
  const { enter, leave } = useBackToClose(mode.kind === 'months', toList);
  const openMonths = (cardId: string) => {
    leftAt.current = { scrollY: window.scrollY, cardId };
    enter();
    setMode({ kind: 'months', cardId });
  };
  useLayoutEffect(() => {
    if (mode.kind !== 'list' || !leftAt.current) return;
    const { scrollY, cardId } = leftAt.current;
    leftAt.current = null;
    window.scrollTo(0, scrollY);
    document.getElementById(monthsButtonId(cardId))?.focus({ preventScroll: true });
  }, [mode.kind]);

  if (mode.kind !== 'list') {
    return (
      <div ref={formTop} className={styles.formTop}>
        {mode.kind === 'newCard' && <CardForm accounts={accounts} checkRate={(t, b) => api.checkRate(t, b)} onSubmit={(input) => api.createCard(input)} onDone={toList} onCancel={toList} />}
        {mode.kind === 'editCard' && <CardEditor key={mode.card.id} card={mode.card} accounts={accounts} today={today} api={api} onDone={toList} onCancel={toList} />}
        {mode.kind === 'addPurchase' && <PurchaseForm cards={cards} today={today} api={api} initialCardId={mode.cardId} onDone={toListWith} onCancel={toList} />}
        {mode.kind === 'payCard' && <CardPaymentForm key={mode.card.id} card={mode.card} accounts={accounts} today={today} api={api} onDone={toListWith} onCancel={toList} />}
        {mode.kind === 'months' && loadMonths && <CardMonths cards={cards} initialCardId={mode.cardId} today={today} load={loadMonths} onBack={leave} />}
        {mode.kind === 'adjustPurchase' && <StatementAdjustForm key={mode.purchase.id} card={mode.card} purchase={mode.purchase} today={today} api={api} onDone={toListWith} onCancel={toList} />}
        {mode.kind === 'editPurchase' && <PurchaseForm key={mode.purchase.id} cards={cards} today={today} api={api} purchase={mode.purchase} onDone={toListWith} onCancel={toList} />}
      </div>
    );
  }

  const hasCreditAccount = accounts.some((a) => a.type === 'CREDIT');
  return (
    <div className={ui.stack}>
      {notice && (
        <p role="status" className={ui.notice}>
          {notice}
        </p>
      )}
      {hasCreditAccount && <p className={styles.warning}>Tienes una cuenta tipo tarjeta de crédito. Si registras aquí esa misma tarjeta, no sumes su deuda dos veces.</p>}
      <button type="button" className={ui.button} disabled={accounts.length === 0} onClick={() => setMode({ kind: 'newCard' })}>
        Agregar tarjeta
      </button>
      {accounts.length === 0 && <p className={styles.help}>Primero crea una cuenta desde la que pagarás la tarjeta.</p>}
      {cards.length === 0 ? (
        <p className={ui.empty}>Aquí verás lo que debes en tus tarjetas de crédito. Empieza agregando una.</p>
      ) : (
        <ul className={styles.list}>
          {cards.map((card) => (
            <CreditCardItem
              key={card.id}
              card={card}
              today={today}
              api={api}
              onPay={() => setMode({ kind: 'payCard', card })}
              onRemindPayment={onRemindPayment && (() => onRemindPayment(card))}
              onMonths={loadMonths && (() => openMonths(card.id))}
              onAddPurchase={() => setMode({ kind: 'addPurchase', cardId: card.id })}
              onEdit={() => setMode({ kind: 'editCard', card })}
              onEditPurchase={(purchase) => setMode({ kind: 'editPurchase', purchase })}
              onAdjustPurchase={(purchase) => setMode({ kind: 'adjustPurchase', card, purchase })}
            />
          ))}
        </ul>
      )}
    </div>
  );
}

/** Qué sigue en una compra: su cuota solo de capital, como el extracto, y la comisión aparte. Nunca «pagada» si aún debe algo. */
function PurchaseStatus({ purchase: p, today }: { purchase: PurchaseView; today: string }) {
  if (p.closedOn) return <p className={styles.meta}>Liquidada el {formatDueDate(p.closedOn, today)}</p>;
  const commission = BigInt(p.commissionOwed) > 0n;
  const overdueInterest = BigInt(p.interestOverdue);
  // Mientras queda capital, el interés que aún no vence se ve solo en el extracto.
  const otherInterest = p.next ? 0n : BigInt(p.interestOwed) - overdueInterest;
  if (!p.next && !commission && overdueInterest === 0n && otherInterest === 0n) return <p className={styles.meta}>Pagada por completo</p>;
  return (
    <div>
      {p.next ? <NextInstallment next={p.next} count={p.installmentCount} today={today} /> : <p className={styles.meta}>Solo falta por pagar:</p>}
      {commission && <CommissionLine amount={p.commissionOwed} dueDate={p.firstDueDate} today={today} />}
      {overdueInterest > 0n && <LateLine text={`Intereses vencidos: ${formatMoneyCompact(overdueInterest)}`} />}
      {otherInterest > 0n && <p className={styles.meta}>{`Intereses ${formatMoneyCompact(otherInterest)}`}</p>}
    </div>
  );
}

/** La comisión se cobra en la fecha de la primera cuota: pasada esa fecha, se dice que venció. */
function CommissionLine({ amount, dueDate, today }: { amount: string; dueDate: string; today: string }) {
  const money = formatMoneyCompact(amount);
  const date = formatDueDate(dueDate, today);
  if (dueDate >= today) return <p className={styles.meta}>{`Comisión ${money} el ${date}`}</p>;
  return <LateLine text={`Comisión vencida el ${date}: ${money}`} />;
}

function LateLine({ text }: { text: string }) {
  return (
    <p className={styles.meta}>
      <strong className={styles.late}>{text}</strong>
    </p>
  );
}

function NextInstallment({ next, count, today }: { next: NextInstallmentView; count: number; today: string }) {
  const amount = formatMoneyCompact(next.capital);
  const date = formatDueDate(next.dueDate, today);
  return (
    <p className={`${styles.meta} ${styles.installment}`}>
      <span>{`cuota ${next.number} de ${count}`}</span>
      {/* El separador va con lo que sigue: si no cabe en la línea, bajan juntos y el punto no se ve. */}
      <span>
        <span className={styles.separator}> · </span>
        {next.dueDate < today ? <strong className={styles.late}>{`Vencida el ${date}: ${amount}`}</strong> : `${amount} el ${date}`}
      </span>
    </p>
  );
}

function CreditCardItem({ card, today, api, onPay, onRemindPayment, onMonths, onAddPurchase, onEdit, onEditPurchase, onAdjustPurchase }: {
  card: CardView;
  today: string;
  api: CardsApi;
  onPay: () => void;
  onRemindPayment?: () => void;
  onMonths?: () => void;
  onAddPurchase: () => void;
  onEdit: () => void;
  onEditPurchase: (purchase: PurchaseView) => void;
  onAdjustPurchase: (purchase: PurchaseView) => void;
}) {
  // Solo una acción abierta por tarjeta, así no se mezclan dos confirmaciones.
  const [panel, setPanel] = useState<string | null>(null);
  const close = () => setPanel(null);
  // Con el primer pago único, los deshacer del sistema anterior dejan su lugar al de la tarjeta.
  const last = card.lastCardPayment;

  return (
    <li className={`${ui.card} ${styles.card}`}>
      <div className={styles.head}>
        <h2 className={styles.name}>{card.name}</h2>
        <p className={styles.debt}>Debes en total {formatMoneyCompact(card.debt)}</p>
        {!card.statement && <p className={styles.next}>Sin cuotas por pagar</p>}
        {BigInt(card.overdue) > 0n && <p className={`${styles.warning} ${styles.overdue}`}>Vencido {formatMoneyCompact(card.overdue)}</p>}
      </div>
      {card.statement && <CardStatement cardName={card.name} statement={card.statement} today={today} />}
      {card.cutDay === null && (
        <div className={styles.cutNotice}>
          <p className={styles.warning}>Agrega el día de corte para que las fechas de tus cuotas salgan exactas.</p>
          <button type="button" className={ui.buttonGhost} aria-label={`Agregar día de corte a ${card.name}`} onClick={onEdit}>
            Agregar día de corte
          </button>
        </div>
      )}
      {card.payable && (
        <button type="button" className={ui.button} aria-label={`Pagar tarjeta ${card.name}`} onClick={onPay}>
          Pagar tarjeta
        </button>
      )}
      {onMonths && (
        <button type="button" id={monthsButtonId(card.id)} className={ui.buttonGhost} aria-label={`Próximos meses de ${card.name}`} onClick={onMonths}>
          Próximos meses
        </button>
      )}
      <button type="button" className={ui.buttonGhost} aria-label={`Agregar compra en ${card.name}`} onClick={onAddPurchase}>
        Agregar compra
      </button>
      {onRemindPayment && <PaymentReminder cardName={card.name} onRemind={onRemindPayment} />}

      {card.purchases.length > 0 && (
        <ul className={styles.rows}>
          {card.purchases.map((p) => (
            <li key={p.id} className={styles.row}>
              <div className={styles.rowTop}>
                <span className={styles.desc}>{p.description}</span>
                <span className={styles.count}>
                  Pagadas {p.paidCount} · faltan {p.installmentCount - p.paidCount}
                </span>
              </div>
              <PurchaseStatus purchase={p} today={today} />
              {p.adjustedOn && <p className={styles.meta}>{`Cuadrada con el extracto el ${formatDueDate(p.adjustedOn, today)}`}</p>}
              {p.adjustmentLock && <p className={styles.help}>{p.adjustmentLock}</p>}
              {panel === `undo:${p.id}` ? (
                <ConfirmPanel
                  label={`Deshacer último pago de ${p.description}`}
                  text="Esta cuota vuelve a quedar pendiente. Si la pagaste desde la app, el dinero vuelve a la cuenta; si la habías marcado como ya pagada, ningún saldo cambia."
                  confirmLabel="Sí, deshacer"
                  onConfirm={() => api.undoLastPayment(p.id, { installment: p.paidInstallments })}
                  onDone={close}
                  onCancel={close}
                />
              ) : panel === `unadjust:${p.id}` ? (
                <ConfirmPanel
                  label={`Quitar ajuste de ${p.description}`}
                  text="La compra vuelve a las cuotas que tenía antes de cuadrarla con el extracto. No se mueve plata de ninguna cuenta."
                  confirmLabel="Sí, quitar ajuste"
                  onConfirm={() => api.removeAdjustment(p.id)}
                  onDone={close}
                  onCancel={close}
                />
              ) : panel === `delete:${p.id}` ? (
                <FeeAwareConfirmPanel
                  loadImpact={() => api.purchaseRemovalImpact(p.id)}
                  label={`Eliminar compra ${p.description}`}
                  text="Se quita la deuda de esta compra. Los pagos que ya hiciste se quedan en tu historial."
                  confirmLabel="Sí, eliminar"
                  onConfirm={() => api.removePurchase(p.id)}
                  onDone={close}
                  onCancel={close}
                />
              ) : (
                <div className={styles.actions}>
                  {!p.closedOn && !p.adjustmentLock && (
                    <button type="button" className={ui.buttonGhost} aria-label={`Cuadrar con el extracto: ${p.description}`} onClick={() => onAdjustPurchase(p)}>
                      Cuadrar con el extracto
                    </button>
                  )}
                  {p.adjustedOn && !p.adjustmentLock && (
                    <button type="button" className={ui.buttonGhost} aria-label={`Quitar ajuste: ${p.description}`} onClick={() => setPanel(`unadjust:${p.id}`)}>
                      Quitar ajuste
                    </button>
                  )}
                  {/* Los pagos de una compra cuadrada van solo con «Pagar tarjeta»: el deshacer por cuota no aplica. */}
                  {!last && !p.adjustedOn && p.paidInstallments > 0 && !p.closedOn && (
                    <button type="button" className={ui.buttonGhost} aria-label={`Deshacer último pago: ${p.description}`} onClick={() => setPanel(`undo:${p.id}`)}>
                      Deshacer último pago
                    </button>
                  )}
                  <button type="button" className={ui.buttonGhost} aria-label={`Editar compra ${p.description}`} onClick={() => onEditPurchase(p)}>
                    Editar
                  </button>
                  <button type="button" className={ui.buttonGhost} aria-label={`Eliminar compra ${p.description}`} onClick={() => setPanel(`delete:${p.id}`)}>
                    Eliminar
                  </button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}

      {card.pendingFees.length > 0 && (
        <div className={styles.fees}>
          <h3 className={styles.feesTitle}>Cuotas de manejo pendientes</h3>
          <ul className={styles.rows}>
            {card.pendingFees.map((f) => {
              const month = formatMonthLong(f.month);
              return (
                <li key={f.month} className={styles.row}>
                  <div className={styles.rowTop}>
                    <span className={styles.desc}>
                      Manejo {card.name} ({month})
                    </span>
                    <span className={styles.figure}>{formatMoneyCompact(f.amount)}</span>
                  </div>
                  <p className={styles.meta}>Vence el {formatDueDate(f.dueDate, today)}</p>
                </li>
              );
            })}
          </ul>
        </div>
      )}

      {last &&
        (panel === 'undo-card' ? (
          <ConfirmPanel
            label={`Deshacer último pago de la tarjeta ${card.name}`}
            text={`Se borra el pago de ${formatMoneyCompact(last.total)} del ${formatDueDate(last.paidOn, today)} y su dinero vuelve a la cuenta. Las cuotas que cubrió vuelven a quedar pendientes.`}
            confirmLabel="Sí, deshacer"
            cancelLabel="Volver"
            onConfirm={() => api.undoLastCardPayment(card.id, { paymentId: last.id })}
            onDone={close}
            onCancel={close}
          />
        ) : (
          <div className={styles.actions}>
            <button type="button" className={ui.buttonGhost} aria-label={`Deshacer último pago de la tarjeta ${card.name}`} onClick={() => setPanel('undo-card')}>
              Deshacer último pago de la tarjeta
            </button>
          </div>
        ))}

      {!last &&
        card.lastPaidFeeMonth &&
        (panel === 'undo-fee' ? (
          <ConfirmPanel
            label={`Deshacer último pago de manejo de ${card.name}`}
            text="Esta cuota de manejo vuelve a quedar pendiente y el dinero vuelve a la cuenta."
            confirmLabel="Sí, deshacer"
            onConfirm={() => api.undoLastFee(card.id, { month: card.lastPaidFeeMonth! })}
            onDone={close}
            onCancel={close}
          />
        ) : (
          <div className={styles.actions}>
            <button type="button" className={ui.buttonGhost} aria-label={`Deshacer último pago de manejo de ${card.name}`} onClick={() => setPanel('undo-fee')}>
              Deshacer último pago de manejo
            </button>
          </div>
        ))}

      {panel === 'delete-card' ? (
        <ConfirmPanel
          label={`Eliminar tarjeta ${card.name}`}
          text="Se borran la tarjeta y sus compras. Los pagos que ya hiciste se quedan en tu historial."
          confirmLabel="Sí, eliminar"
          onConfirm={() => api.removeCard(card.id)}
          onDone={close}
          onCancel={close}
        />
      ) : (
        <div className={styles.actions}>
          <button type="button" className={ui.buttonGhost} aria-label={`Editar tarjeta ${card.name}`} onClick={onEdit}>
            Editar tarjeta
          </button>
          <button type="button" className={ui.buttonGhost} aria-label={`Eliminar tarjeta ${card.name}`} onClick={() => setPanel('delete-card')}>
            Eliminar tarjeta
          </button>
        </div>
      )}
    </li>
  );
}
