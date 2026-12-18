'use client';

import { AccountCards, AvailableBalanceCard, CardDebtStat, ExpectedIncomeNote, PaymentAlerts, SpendingHomeCard, UpcomingCommitments, horizonEnd, isHorizon, ui } from '@finanzas/ui';
import { useSearchParams } from 'next/navigation';
import { InstallPrompt } from '@/pwa/install';
import { useServices } from '@/state/services-provider';
import { useLive } from '@/state/use-live';
import { useToday } from '@/state/use-today';
import { BackupReminder } from './BackupReminder';
import { routes } from './routes';
import { WelcomeCard } from './WelcomeCard';

export function HomeScreen() {
  const h = useSearchParams().get('h');
  const horizon = isHorizon(h) ? h : 'month';
  const today = useToday();
  const { data, error } = useLive(
    async (s) => {
      const [projection, paymentAlerts, hasSample, reminderDue, lastBackupAt, spending, cardDebt] = await Promise.all([
        s.summary.projection(horizonEnd(horizon, s.today())),
        // Igual que el gasto, más abajo: un fallo aquí no debe dejar sin Inicio.
        s.summary.paymentAlerts().catch(() => []),
        s.data.hasSample(),
        s.backup.reminderDue(),
        s.backup.lastBackupAt(),
        // La tarjeta de gasto es un extra: si no se puede calcular, Inicio sigue funcionando sin ella.
        s.spending.month(undefined).catch(() => null),
        s.cards.debtSummary(),
      ]);
      return { projection, paymentAlerts, hasSample, reminderDue, lastBackupAt, spending, cardDebt };
    },
    [horizon, today],
  );
  const services = useServices();

  if (error && !data) return <p role="alert" className={ui.alert}>{error}</p>;
  if (!data) return <p className={ui.empty}>Cargando…</p>;

  const { projection, paymentAlerts, hasSample, reminderDue, lastBackupAt, spending, cardDebt } = data;
  if (projection.accounts.length === 0) {
    return <WelcomeCard onLoadSample={() => services.data.loadSample()} />;
  }

  const names = new Map(projection.accounts.map((a) => [a.accountId, a.name]));
  return (
    <>
      <h1 className="sr-only">Inicio</h1>
      {hasSample && (
        <section className={`${ui.card} ${ui.stack}`} aria-label="Datos de ejemplo">
          <p>Estás viendo datos de ejemplo. Cuando quieras empezar con los tuyos, bórralos.</p>
          <button type="button" className={ui.buttonGhost} onClick={() => void services.data.removeSample()}>
            Borrar datos de ejemplo
          </button>
        </section>
      )}
      <PaymentAlerts alerts={paymentAlerts} today={today} payHref={routes.payCard} />
      <AvailableBalanceCard projection={projection} horizon={horizon} horizonHref={routes.homeHorizon} />
      <ExpectedIncomeNote
        expectedIncome={projection.expectedIncome}
        availableWithIncome={projection.availableWithIncome}
        lowestWithIncome={projection.lowestWithIncome}
        lastExpectedIncomeDate={projection.lastExpectedIncomeDate}
      />
      {spending && spending.total !== '0' && <SpendingHomeCard total={spending.total} href={routes.spending()} />}
      {cardDebt.hasCards && <CardDebtStat debt={cardDebt.debt} />}
      <AccountCards accounts={projection.accounts} editHref={routes.editAccount} />
      <UpcomingCommitments commitments={projection.commitments} accountNames={names} cardsHref={routes.scheduledCards} />
      {reminderDue && <BackupReminder lastBackupAt={lastBackupAt} />}
      <InstallPrompt />
    </>
  );
}

