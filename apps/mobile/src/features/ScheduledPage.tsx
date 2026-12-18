'use client';

import { CardsScreen, ScheduledKindSwitch, ScheduledScreen, ui } from '@finanzas/ui';
import { useRouter, useSearchParams } from 'next/navigation';
import { useEffect } from 'react';
import { useServices } from '@/state/services-provider';
import { useLive } from '@/state/use-live';
import { downloadFile } from './download-file';
import { routes } from './routes';

type Kind = 'expenses' | 'incomes' | 'cards';

function kindOf(tipo: string | null): Kind {
  if (tipo === 'ingresos') return 'incomes';
  return tipo === 'tarjetas' ? 'cards' : 'expenses';
}

export function ScheduledPage() {
  const services = useServices();
  const router = useRouter();
  const params = useSearchParams();
  const kind = kindOf(params.get('tipo'));
  const payCardId = params.get('pagar') ?? undefined;
  const { data, error } = useLive(
    async (s) => {
      const [items, cards, accounts] = await Promise.all([
        kind === 'cards' ? [] : kind === 'incomes' ? s.scheduledIncomes.list() : s.scheduled.list(),
        kind === 'cards' ? s.cards.list() : [],
        s.accounts.list(),
      ]);
      return { items, cards, accounts, kind };
    },
    [kind],
  );
  // Con la pantalla ya abierta en el pago, se quita de la dirección: recargar o volver atrás no debe abrirlo otra vez.
  const opened = payCardId !== undefined && data?.kind === 'cards';
  useEffect(() => {
    if (opened) router.replace(routes.scheduledCards, { scroll: false });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [opened]);
  if (error && !data) return <p role="alert" className={ui.alert}>{error}</p>;
  if (!data) return <p className={ui.empty}>Cargando…</p>;
  return (
    <>
      <h1 className={ui.pageTitle}>Programados</h1>
      <ScheduledKindSwitch active={kind} expensesHref={routes.scheduled} incomesHref={routes.scheduledIncomes} cardsHref={routes.scheduledCards} />
      {/* Al cambiar de pestaña, la lista de la otra sigue en pantalla hasta que llegan los datos nuevos: no se muestra. */}
      {data.kind !== kind ? (
        <p className={ui.empty}>Cargando…</p>
      ) : kind === 'cards' ? (
        <CardsScreen
          key="cards"
          cards={data.cards}
          accounts={data.accounts}
          today={services.today()}
          api={services.cards}
          onRemindPayment={(card) => downloadFile(services.paymentReminder(card), 'text/calendar;charset=utf-8')}
          loadMonths={() => services.cardMonths.load()}
          initialPayCardId={payCardId}
        />
      ) : kind === 'incomes' ? (
        <ScheduledScreen
          key="incomes"
          kind="income"
          withCategory
          items={data.items}
          accounts={data.accounts}
          today={services.today()}
          onCreate={(input) => services.scheduledIncomes.create(input)}
          onUpdate={(id, input) => services.scheduledIncomes.update(id, input)}
          onSettle={(id, through) => services.scheduledIncomes.receive(id, through)}
          onDelete={(id) => services.scheduledIncomes.remove(id)}
        />
      ) : (
        <ScheduledScreen
          key="expenses"
          withCategory
          items={data.items}
          accounts={data.accounts}
          today={services.today()}
          onCreate={(input) => services.scheduled.create(input)}
          onUpdate={(id, input) => services.scheduled.update(id, input)}
          onSettle={(id, through) => services.scheduled.settle(id, through)}
          onDelete={(id) => services.scheduled.remove(id)}
        />
      )}
    </>
  );
}
