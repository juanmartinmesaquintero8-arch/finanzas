import { createCardPayment } from './card-payment';
import { CardPurchase, CardPurchaseProps } from './card-purchase';
import { cardStatement } from './card-statement';
import { cop, d, nu } from './nu.fixtures';
import { paymentsByMonth, upcomingPayments, UpcomingPayment } from './upcoming-payments';

const purchase = (o: Partial<CardPurchaseProps> = {}) =>
  CardPurchase.create({
    id: 'p1',
    cardId: 'c1',
    description: 'Silla',
    amount: cop(500_000),
    installments: 5,
    purchaseDate: d('2026-12-01'),
    firstDueDate: d('2027-01-18'),
    monthlyRatePpm: 0,
    paidInstallments: 0,
    dueDayAnchor: 18,
    ...o,
  });

const iso = (date: Date | undefined) => date?.toISOString().slice(0, 10);
const dates = (payments: readonly UpcomingPayment[]) => payments.map((p) => iso(p.dueDate));
const lines = (p: UpcomingPayment) =>
  p.lines.map((l) => [l.kind, l.description ?? l.feeMonth ?? '', l.installment ? `${l.installment.number}/${l.installment.count}` : '', l.amount.amount, l.overdue]);

describe('upcomingPayments', () => {
  const on = d('2026-12-29'); // El extracto que se paga el 18 de enero ya cortó el 28 de diciembre.

  it('un pago por fecha, desde el próximo hasta la última cuota, con cada cuota y su capital', () => {
    const payments = upcomingPayments(nu(), [purchase()], [], on);
    expect(dates(payments)).toEqual(['2027-01-18', '2027-02-18', '2027-03-18', '2027-04-18', '2027-05-18']);
    expect(lines(payments[0])).toEqual([['CAPITAL', 'Silla', '1/5', 100_000n, false]]);
    expect(lines(payments[4])).toEqual([['CAPITAL', 'Silla', '5/5', 100_000n, false]]);
    expect(payments[0].lines[0].dueDate).toEqual(d('2027-01-18'));
  });

  it('el capital va por compra, la comisión aparte, y los intereses en una sola línea', () => {
    const purchases = [
      purchase({ monthlyRatePpm: 20_000 }),
      purchase({ id: 'p2', description: 'Avance', amount: cop(300_000), installments: 3, monthlyRatePpm: 20_000, commission: cop(6_000), purchaseDate: d('2026-12-02') }),
    ];
    const [first, second] = upcomingPayments(nu(), purchases, [], on);
    expect(lines(first)).toEqual([
      ['CAPITAL', 'Silla', '1/5', 100_000n, false],
      ['CAPITAL', 'Avance', '1/3', 100_000n, false],
      ['COMMISSION', 'Avance', '', 6_000n, false],
      ['INTEREST', '', '', 16_000n, false], // 2 % de 500.000 y de 300.000.
    ]);
    expect(first.total).toEqual(cop(222_000));
    expect(lines(second).at(-1)).toEqual(['INTEREST', '', '', 12_000n, false]);
  });

  it('lo vencido va en el primer pago, en líneas aparte y sumado en `overdue`', () => {
    const late = d('2027-02-01'); // La cuota del 18 de enero no se pagó.
    const [first, second] = upcomingPayments(nu({ fee: { kind: 'FIXED_MONTHLY', amount: cop(10_000) }, feeStartMonth: '2026-12' }), [purchase({ monthlyRatePpm: 20_000 })], [], late);
    expect(iso(first.dueDate)).toBe('2027-02-18');
    expect(lines(first)).toEqual([
      ['CAPITAL', 'Silla', '1/5', 100_000n, true],
      ['INTEREST', '', '', 10_000n, true],
      ['FEE', '2026-12', '', 10_000n, true],
      ['CAPITAL', 'Silla', '2/5', 100_000n, false],
      ['INTEREST', '', '', 8_000n, false],
      ['FEE', '2027-01', '', 10_000n, false],
    ]);
    expect(iso(first.lines[0].dueDate)).toBe('2027-01-18');
    expect(first.overdue).toEqual(cop(120_000));
    expect(second.overdue).toEqual(cop(0));
  });

  it('con un pago parcial, solo lo que falta; pagado el próximo, empieza en el siguiente', () => {
    const pay = (capital: number) =>
      createCardPayment({ id: 'x', cardId: 'c1', seq: 1, paidOn: on, fromAccountId: 'a1', total: cop(capital), transactionIds: [], allocations: [{ kind: 'INSTALLMENT', purchaseId: 'p1', number: 1, interest: cop(0), capital: cop(capital) }] });
    expect(lines(upcomingPayments(nu(), [purchase()], [pay(40_000)], on)[0])).toEqual([['CAPITAL', 'Silla', '1/5', 60_000n, false]]);
    expect(dates(upcomingPayments(nu(), [purchase()], [pay(100_000)], on))[0]).toBe('2027-02-18');
  });

  it('el manejo de todos los meses llega hasta la última cuota; sin cuotas, solo el próximo pago', () => {
    const card = nu({ fee: { kind: 'FIXED_MONTHLY', amount: cop(10_000) }, feeStartMonth: '2026-12' });
    const payments = upcomingPayments(card, [purchase({ installments: 2 })], [], on);
    expect(dates(payments)).toEqual(['2027-01-18', '2027-02-18']);
    expect(payments.map((p) => lines(p).at(-1))).toEqual([
      ['FEE', '2026-12', '', 10_000n, false],
      ['FEE', '2027-01', '', 10_000n, false],
    ]);
    const only = upcomingPayments(card, [], [], on);
    expect(only.map(lines)).toEqual([[['FEE', '2026-12', '', 10_000n, false]]]);
  });

  it('el manejo por movimiento solo cuenta las compras ya hechas, aunque no queden cuotas', () => {
    const card = nu({ fee: { kind: 'ON_MOVEMENT', amount: cop(10_000) }, feeStartMonth: '2026-12' });
    // La compra del 29 de diciembre es del ciclo de enero: su manejo se paga el 18 de febrero, aunque ya se liquidó.
    const closed = purchase({ purchaseDate: d('2026-12-29'), firstDueDate: d('2027-02-18'), closedOn: d('2026-12-29') });
    expect(upcomingPayments(card, [closed], [], on).map((p) => [iso(p.dueDate), lines(p)])).toEqual([['2027-02-18', [['FEE', '2027-01', '', 10_000n, false]]]]);
    const fees = upcomingPayments(card, [purchase()], [], on).flatMap((p) => p.lines.filter((l) => l.kind === 'FEE'));
    expect(fees.map((l) => l.feeMonth)).toEqual(['2026-12']);
  });

  it('sin nada por pagar no hay pagos', () => {
    expect(upcomingPayments(nu(), [], [], on)).toEqual([]);
    expect(upcomingPayments(nu(), [purchase({ closedOn: on })], [], on)).toEqual([]);
  });

  it('el próximo pago es el «Pago mínimo» si el extracto ya cortó; si no, dice cuánto le falta a ese mínimo', () => {
    const purchases = [purchase({ monthlyRatePpm: 20_000 })];
    const closed = upcomingPayments(nu(), purchases, [], on)[0];
    expect(closed.total).toEqual(cardStatement(nu(), purchases, [], on).minimumPayment);
    expect(closed.notInMinimum).toEqual(cop(0));
    const open = d('2026-12-20');
    const [first, second] = upcomingPayments(nu(), purchases, [], open);
    expect(cardStatement(nu(), purchases, [], open).minimumPayment).toEqual(cop(0));
    expect(first.notInMinimum).toEqual(cop(110_000));
    expect(second.notInMinimum).toBeUndefined();
  });

  it('una compra de hoy con la primera cuota puesta a mano en el extracto ya cortado también se dice aparte', () => {
    // El extracto cortó el 28 y la compra es del 29: la app la suma al mínimo desde mañana.
    const [first] = upcomingPayments(nu(), [purchase({ purchaseDate: on })], [], on);
    expect([first.total, first.notInMinimum]).toEqual([cop(100_000), cop(100_000)]);
    expect(upcomingPayments(nu(), [purchase({ purchaseDate: on })], [], d('2026-12-30'))[0].notInMinimum).toEqual(cop(0));
  });

  it('una compra con otro día de pago va en la fecha de la tarjeta que la recoge, y conserva su propia fecha', () => {
    const [first] = upcomingPayments(nu(), [purchase({ firstDueDate: d('2027-01-20'), dueDayAnchor: undefined })], [], on);
    expect([iso(first.dueDate), iso(first.lines[0].dueDate)]).toEqual(['2027-02-18', '2027-01-20']);
  });

  it('el pago del 31 cae el último día de cada mes', () => {
    const payments = upcomingPayments(nu({ dueDay: 31, cutDay: 15 }), [purchase({ firstDueDate: d('2027-01-31'), dueDayAnchor: 31 })], [], on);
    expect(dates(payments)).toEqual(['2027-01-31', '2027-02-28', '2027-03-31', '2027-04-30', '2027-05-31']);
  });

  it('una cuota del extracto solo de intereses no cuenta como cuota', () => {
    const adjusted = purchase().adjust({ madeOn: on, afterSeq: 0, dueDate: d('2027-01-18'), capital: cop(0), interest: cop(7_000), balance: cop(300_000), remaining: 3, nextDueDate: d('2027-02-18'), dueDayAnchor: 18 });
    const [first, second] = upcomingPayments(nu(), [adjusted], [], on);
    expect(lines(first)).toEqual([['INTEREST', '', '', 7_000n, false]]);
    expect(lines(second)).toEqual([['CAPITAL', 'Silla', '1/3', 100_000n, false]]);
  });

  it('no cuenta las compras ni los pagos de otra tarjeta', () => {
    const other = purchase({ id: 'p9', cardId: 'c2' });
    expect(upcomingPayments(nu(), [other], [], on)).toEqual([]);
  });
});

describe('paymentsByMonth', () => {
  const on = d('2026-12-29');

  it('junta las tarjetas por mes de pago, con el subtotal de cada una', () => {
    const azul = upcomingPayments(nu(), [purchase({ installments: 2, amount: cop(200_000) })], [], on);
    const roja = upcomingPayments(nu({ id: 'c2', dueDay: 5, cutDay: 20 }), [purchase({ id: 'p2', cardId: 'c2', installments: 1, amount: cop(50_000), firstDueDate: d('2027-02-05') })], [], on);
    const months = paymentsByMonth([{ cardId: 'c1', payments: azul }, { cardId: 'c2', payments: roja }]);
    expect(months.map((m) => [m.month, m.total?.amount, m.cards.map((c) => [c.cardId, iso(c.payment.dueDate), c.payment.total.amount])])).toEqual([
      ['2027-01', 100_000n, [['c1', '2027-01-18', 100_000n]]],
      ['2027-02', 150_000n, [['c2', '2027-02-05', 50_000n], ['c1', '2027-02-18', 100_000n]]],
    ]);
  });

  it('un mes sin pagos en la mitad aparece en cero, para que el tiempo se lea bien', () => {
    const early = purchase({ installments: 1, amount: cop(10_000) });
    const later = purchase({ id: 'p2', installments: 1, amount: cop(20_000), firstDueDate: d('2027-04-18') });
    const months = paymentsByMonth([{ cardId: 'c1', payments: upcomingPayments(nu(), [early, later], [], on) }]);
    expect(months.map((m) => [m.month, m.total.amount])).toEqual([['2027-01', 10_000n], ['2027-02', 0n], ['2027-03', 0n], ['2027-04', 20_000n]]);
  });

  it('sin pagos no hay meses', () => {
    expect(paymentsByMonth([])).toEqual([]);
    expect(paymentsByMonth([{ cardId: 'c1', payments: [] }])).toEqual([]);
  });
});
