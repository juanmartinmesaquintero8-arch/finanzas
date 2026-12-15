import { Money } from '../money/money';
import { DomainValidationError } from '../shared/domain-validation.error';
import { Allocation, CardPayment, createCardPayment } from './card-payment';
import { CardPurchase, CardPurchaseProps } from './card-purchase';
import { StatementAdjustment, uncountedRows } from './statement-adjustment';
import { computeSchedule } from './purchase-schedule';
import { cardCommitments } from './card-commitments';
import { cardCommitmentsWithPayments, cardDebtWithPayments, cardDue } from './card-due';
import { CreditCard } from './credit-card';
import { cardDebt, settleOffer } from './installments';

const d = (s: string) => new Date(`${s}T00:00:00Z`);
const cop = (n: bigint | number) => Money.of(n, 'COP');

/** Avance inventado: 600.000 a 6 cuotas, 2 % mensual, pago el 18, corte el 28. */
const make = (o: Partial<CardPurchaseProps> = {}) =>
  CardPurchase.create({
    id: 'p1',
    cardId: 'c1',
    description: 'Avance',
    amount: cop(600_000),
    installments: 6,
    purchaseDate: d('2026-07-05'),
    firstDueDate: d('2026-08-18'),
    monthlyRatePpm: 20_000,
    paidInstallments: 0,
    dueDayAnchor: 18,
    ...o,
  });

const adjustment = (o: Partial<StatementAdjustment> = {}): StatementAdjustment => ({
  madeOn: d('2026-12-02'),
  afterSeq: 0,
  dueDate: d('2026-12-18'),
  capital: cop(0),
  interest: cop(7_100),
  balance: cop(260_000),
  remaining: 3,
  nextDueDate: d('2027-01-18'),
  ...o,
});

const inst = (number: number, interest: number, capital: number, purchaseId = 'p1'): Allocation => ({
  kind: 'INSTALLMENT',
  purchaseId,
  number,
  interest: cop(interest),
  capital: cop(capital),
});
const pay = (seq: number, paidOn: string, allocations: Allocation[]): CardPayment =>
  createCardPayment({
    id: `x${seq}`,
    cardId: 'c1',
    seq,
    paidOn: d(paidOn),
    fromAccountId: 'a1',
    total: Money.sum(
      allocations.map((a) => (a.kind === 'INSTALLMENT' ? a.interest.add(a.capital) : a.kind === 'EXTRA' ? a.capital : a.amount)),
      'COP',
    ),
    allocations,
    transactionIds: [],
  });

const rows = (purchase: CardPurchase, payments: CardPayment[] = [], on = d('2026-12-02')) =>
  computeSchedule(purchase, payments, 28, on, 18).map((r) => ({
    number: r.number,
    dueDate: r.dueDate.toISOString().slice(0, 10),
    capital: r.capitalDue.amount,
    interest: r.interestDue.amount,
    capitalPaid: r.capitalPaid.amount,
    interestPaid: r.interestPaid.amount,
  }));

describe('CardPurchase con ajuste del extracto', () => {
  it('guarda el ajuste con sus fechas al inicio del día y lo conserva al recrear la compra', () => {
    const p = make().adjust(adjustment({ madeOn: new Date('2026-12-02T15:30:00Z') }));
    expect(p.adjustment?.madeOn).toEqual(d('2026-12-02'));
    expect(CardPurchase.create(p.toProps()).adjustment).toEqual(p.adjustment);
    expect(CardPurchase.create({ ...p.toProps(), description: 'Otro nombre' }).adjustment).toEqual(p.adjustment);
  });

  it('quitar el ajuste devuelve exactamente la compra de antes', () => {
    const before = make();
    expect(before.adjust(adjustment()).withoutAdjustment().toProps()).toEqual(before.toProps());
  });

  it.each<[string, Partial<StatementAdjustment>]>([
    ['capital negativo', { capital: cop(-1) }],
    ['intereses negativos', { interest: cop(-1) }],
    ['saldo negativo', { balance: cop(-1) }],
    ['saldo sin cuotas', { remaining: 0 }],
    ['más de 72 cuotas', { remaining: 73 }],
    ['cuotas no enteras', { remaining: 1.5 }],
    ['cuotas sin saldo', { balance: cop(0), remaining: 2, capital: cop(10) }],
    ['siguiente cuota el mismo día límite', { nextDueDate: d('2026-12-18') }],
    ['siguiente cuota antes del día límite', { nextDueDate: d('2026-11-18') }],
    ['nada que cobrar ni saldo', { capital: cop(0), interest: cop(0), balance: cop(0), remaining: 0 }],
    ['orden de pago negativo', { afterSeq: -1 }],
    ['orden de pago no entero', { afterSeq: 1.5 }],
    ['fecha límite inválida', { dueDate: new Date('x') }],
    ['fecha del ajuste inválida', { madeOn: new Date('x') }],
    ['otra moneda', { interest: Money.of(7_100, 'USD') }],
  ])('rechaza %s', (_, o) => {
    expect(() => make().adjust(adjustment(o))).toThrow(DomainValidationError);
  });

  it('sin saldo, cero cuotas sirve (el extracto cobra lo último)', () => {
    expect(make().adjust(adjustment({ capital: cop(100_000), balance: cop(0), remaining: 0 })).adjustment?.remaining).toBe(0);
  });

  it('una compra liquidada no se cuadra', () => {
    expect(() => make().close(d('2026-10-01')).adjust(adjustment())).toThrow(DomainValidationError);
  });
});

describe('computeSchedule de una compra cuadrada', () => {
  it('cuota del extracto con lo escrito y luego el saldo en cuotas iguales con interés estimado sobre el saldo', () => {
    const p = make().adjust(adjustment({ capital: cop(50_000), interest: cop(7_123), balance: cop(260_000), remaining: 3 }));
    expect(rows(p)).toEqual([
      { number: 1, dueDate: '2026-12-18', capital: 50_000n, interest: 7_123n, capitalPaid: 0n, interestPaid: 0n },
      { number: 2, dueDate: '2027-01-18', capital: 86_668n, interest: 5_200n, capitalPaid: 0n, interestPaid: 0n },
      { number: 3, dueDate: '2027-02-18', capital: 86_666n, interest: 3_467n, capitalPaid: 0n, interestPaid: 0n },
      { number: 4, dueDate: '2027-03-18', capital: 86_666n, interest: 1_733n, capitalPaid: 0n, interestPaid: 0n },
    ]);
  });

  it('las cuotas del saldo siguen el día de pago de la tarjeta guardado en el ajuste, aunque la compra no tenga ancla', () => {
    const p = make({ dueDayAnchor: undefined }).adjust(
      adjustment({ dueDate: d('2026-10-31'), madeOn: d('2026-10-20'), nextDueDate: d('2026-11-30'), capital: cop(0), interest: cop(0), balance: cop(90_000), remaining: 3, dueDayAnchor: 31 }),
    );
    expect(rows(p).map((r) => r.dueDate)).toEqual(['2026-11-30', '2026-12-31', '2027-01-31']);
    expect(() => make().adjust(adjustment({ dueDayAnchor: 32 }))).toThrow(DomainValidationError);
    expect(() => make().adjust(adjustment({ dueDayAnchor: 1.5 }))).toThrow(DomainValidationError);
  });

  it('sin capital ni intereses en el extracto no hay cuota del extracto', () => {
    const p = make().adjust(adjustment({ capital: cop(0), interest: cop(0), balance: cop(90_000), remaining: 2 }));
    expect(rows(p).map((r) => [r.number, r.dueDate, r.capital])).toEqual([
      [1, '2027-01-18', 45_000n],
      [2, '2027-02-18', 45_000n],
    ]);
  });

  it('ignora las cuotas pagadas heredadas y los pagos de la tarjeta hasta `afterSeq`; los posteriores sí cuentan', () => {
    const before = [pay(1, '2026-08-18', [inst(1, 12_000, 100_000)]), pay(2, '2026-09-18', [inst(2, 10_000, 100_000)])];
    const p = make({ paidInstallments: 0 }).adjust(adjustment({ afterSeq: 2, capital: cop(0), interest: cop(7_100), balance: cop(260_000), remaining: 3 }));
    expect(rows(p, before)).toEqual(rows(p));
    const later = pay(3, '2026-12-10', [inst(1, 7_100, 0)]);
    expect(rows(p, [...before, later])[0]).toMatchObject({ number: 1, interestPaid: 7_100n });
  });

  it('una compra con cuotas heredadas pagadas, al cuadrarla, sale solo del ajuste', () => {
    const p = make({ paidInstallments: 3 }).adjust(adjustment());
    expect(rows(p)).toEqual(rows(make().adjust(adjustment())));
  });

  it('el interés de la cuota del extracto queda fijo aunque se pague antes o después', () => {
    const p = make().adjust(adjustment({ capital: cop(50_000), interest: cop(7_123) }));
    const early = pay(1, '2026-12-03', [inst(1, 7_123, 50_000)]);
    expect(rows(p, [early])[0]).toMatchObject({ interest: 7_123n, interestPaid: 7_123n, capitalPaid: 50_000n });
  });

  it('la cuota del extracto ya está facturada el día del ajuste, aunque el corte aún no llegue', () => {
    const p = make().adjust(adjustment({ madeOn: d('2026-11-20') }));
    const [first] = computeSchedule(p, [], 28, d('2026-11-20'), 18);
    expect(first.cutDate.getTime()).toBeLessThan(d('2026-11-20').getTime());
  });
});

describe('los cálculos sin pagos también usan el ajuste', () => {
  const card = CreditCard.create({ id: 'c1', name: 'Visa', dueDay: 18, cutDay: 28, paymentAccountId: 'a1', fee: { kind: 'NONE' }, feeStartMonth: '2026-07' });
  const adjusted = make().adjust(adjustment({ capital: cop(50_000), interest: cop(7_123), balance: cop(260_000), remaining: 3 }));

  it('cardDebt: el capital que cobra el extracto más el saldo', () => {
    expect(cardDebt([adjusted]).amount).toBe(310_000n);
    expect(cardDebtWithPayments([card], [adjusted], []).amount).toBe(310_000n);
  });

  it('settleOffer: capital pendiente más el interés fijado del extracto', () => {
    expect(settleOffer(adjusted)).toEqual({ capital: cop(310_000), interest: cop(7_123), total: cop(317_123) });
    const onlyBalance = make().adjust(adjustment({ capital: cop(0), interest: cop(0), balance: cop(90_000), remaining: 2 }));
    expect(settleOffer(onlyBalance).interest.amount).toBe(1_800n);
  });

  it('cardCommitments da las mismas cuotas que cardCommitmentsWithPayments sin pagos', () => {
    const from = d('2026-12-02');
    const to = d('2027-12-31');
    const plain = cardCommitments([card], [adjusted], from, to);
    expect(plain).toEqual(cardCommitmentsWithPayments([card], [adjusted], [], from, to));
    expect(plain.map((c) => [c.description, c.amount.amount])).toEqual([
      ['Avance (cuota 1/4)', 57_123n],
      ['Avance (cuota 2/4)', 91_868n],
      ['Avance (cuota 3/4)', 90_133n],
      ['Avance (cuota 4/4)', 88_399n],
    ]);
  });

  it('una cuota del extracto solo de intereses no se cuenta como cuota: se llama «intereses del extracto», como en la tarjeta', () => {
    const onlyInterest = make().adjust(adjustment({ capital: cop(0), interest: cop(7_100), balance: cop(260_000), remaining: 3 }));
    const from = d('2026-12-02');
    const to = d('2027-12-31');
    const expected = ['Avance (intereses del extracto)', 'Avance (cuota 1/3)', 'Avance (cuota 2/3)', 'Avance (cuota 3/3)'];
    expect(cardCommitments([card], [onlyInterest], from, to).map((c) => c.description)).toEqual(expected);
    expect(cardCommitmentsWithPayments([card], [onlyInterest], [], from, to).map((c) => c.description)).toEqual(expected);
    expect(uncountedRows(onlyInterest)).toBe(1);
    expect(uncountedRows(adjusted)).toBe(0);
    expect(uncountedRows(make())).toBe(0);
  });

  it('la comisión se sigue facturando con la primera cuota original, no con la del ajuste', () => {
    const advance = make({ commission: cop(5_000), firstDueDate: d('2026-12-18'), purchaseDate: d('2026-11-03') });
    const shifted = advance.adjust(adjustment({ madeOn: d('2026-12-01'), capital: cop(0), interest: cop(0), balance: cop(600_000), remaining: 6 }));
    const kinds = (p: CardPurchase) => cardDue(card, [p], [], d('2026-12-01')).map((i) => [i.kind, i.amount.amount, i.dueDate.toISOString().slice(0, 10)]);
    expect(kinds(shifted)).toEqual([['COMMISSION', 5_000n, '2026-12-18']]);
    expect(kinds(advance)).toContainEqual(['COMMISSION', 5_000n, '2026-12-18']);
  });
});
