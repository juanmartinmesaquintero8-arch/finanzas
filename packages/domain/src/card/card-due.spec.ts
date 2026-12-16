import { Money } from '../money/money';
import { avance, nu, payC } from './nu.fixtures';
import { CardPurchase, CardPurchaseProps } from './card-purchase';
import { Allocation, CardPayment, createCardPayment } from './card-payment';
import { cardCommitments } from './card-commitments';
import { cardCommitmentsWithPayments, cardDebtWithPayments, cardDue, maxPayment, nextPaymentDate, purchaseBalances } from './card-due';
import { allocatePayment } from './payment-allocation';
import { CreditCard, CreditCardProps } from './credit-card';
import { cardDebt, firstDueDateFor } from './installments';

const d = (s: string) => new Date(`${s}T00:00:00Z`);
const cop = (n: bigint | number) => Money.of(n, 'COP');
const card = (o: Partial<CreditCardProps> = {}) =>
  CreditCard.create({ id: 'c1', name: 'Visa', dueDay: 15, paymentAccountId: 'a1', fee: { kind: 'NONE' }, feeStartMonth: '2026-01', ...o });
const make = (o: Partial<Omit<CardPurchaseProps, 'amount'>> & { amount?: bigint | number } = {}) => {
  const { amount = 1_200_000, ...rest } = o;
  return CardPurchase.create({
    id: 'p1',
    cardId: 'c1',
    description: 'Compra',
    amount: Money.of(amount, 'COP'),
    installments: 12,
    purchaseDate: d('2026-01-10'),
    firstDueDate: d('2026-02-15'),
    monthlyRatePpm: 20_000,
    paidInstallments: 0,
    ...rest,
  });
};
const inst = (number: number, interest: number, capital: number, purchaseId = 'p1'): Allocation => ({
  kind: 'INSTALLMENT',
  purchaseId,
  number,
  interest: cop(interest),
  capital: cop(capital),
});
const pay = (seq: number, paidOn: Date, allocations: Allocation[], cardId = 'c1'): CardPayment =>
  createCardPayment({
    id: `pay${seq}`,
    cardId,
    seq,
    paidOn,
    fromAccountId: 'a1',
    total: cop(allocations.reduce((a, x) => a + (x.kind === 'INSTALLMENT' ? x.interest.amount + x.capital.amount : x.kind === 'EXTRA' ? x.capital.amount : x.amount.amount), 0n)),
    allocations,
    extraMode: allocations.some((a) => a.kind === 'EXTRA') ? 'SHORTEN' : undefined,
    transactionIds: [],
  });
const view = (items: ReturnType<typeof cardDue>) =>
  items.map((i) => [i.kind, i.purchaseId ?? i.month, i.number ?? null, i.dueDate.toISOString().slice(0, 10), i.amount.amount, i.overdue]);

describe('nextPaymentDate', () => {
  it('el día de pago de este mes si no ha pasado (hoy incluido); si no, el del siguiente, ajustado a fin de mes', () => {
    expect(nextPaymentDate(d('2026-03-01'), 15)).toEqual(d('2026-03-15'));
    expect(nextPaymentDate(d('2026-03-15'), 15)).toEqual(d('2026-03-15'));
    expect(nextPaymentDate(d('2026-03-16'), 15)).toEqual(d('2026-04-15'));
    expect(nextPaymentDate(d('2026-02-10'), 31)).toEqual(d('2026-02-28'));
  });
});

describe('cardDue', () => {
  it('sin pagos: lo vencido y lo del periodo, cada parte por separado', () => {
    expect(view(cardDue(card(), [make()], [], d('2026-03-01')))).toEqual([
      ['INTEREST', 'p1', 1, '2026-02-15', 24_000n, true],
      ['CAPITAL', 'p1', 1, '2026-02-15', 100_000n, true],
      // Sin pagos nuevos nada cambia frente al plan (la cuota 1 se supone pagada a tiempo).
      ['INTEREST', 'p1', 2, '2026-03-15', 22_000n, false],
      ['CAPITAL', 'p1', 2, '2026-03-15', 100_000n, false],
    ]);
  });

  it('pago parcial: lo que falta queda vencido y la cuota siguiente cobra interés por ello', () => {
    const p1 = pay(1, d('2026-02-15'), [inst(1, 24_000, 36_000)]);
    expect(view(cardDue(card(), [make()], [p1], d('2026-03-01')))).toEqual([
      ['CAPITAL', 'p1', 1, '2026-02-15', 64_000n, true],
      ['INTEREST', 'p1', 2, '2026-03-15', 23_280n, false],
      ['CAPITAL', 'p1', 2, '2026-03-15', 100_000n, false],
    ]);
  });

  it('el día del vencimiento la cuota es del periodo, no vencida', () => {
    expect(view(cardDue(card(), [make()], [], d('2026-02-15')))).toEqual([
      ['INTEREST', 'p1', 1, '2026-02-15', 24_000n, false],
      ['CAPITAL', 'p1', 1, '2026-02-15', 100_000n, false],
    ]);
  });

  it('manejo: vencido y del periodo, restando lo pagado y feesSettledThrough', () => {
    const fee = card({ fee: { kind: 'FIXED_MONTHLY', amount: cop(26_000) } });
    const items = cardDue(fee, [], [], d('2026-03-01'));
    expect(view(items)).toEqual([
      ['FEE', '2026-01', null, '2026-02-15', 26_000n, true],
      ['FEE', '2026-02', null, '2026-03-15', 26_000n, false],
    ]);
    const partial = pay(1, d('2026-02-15'), [{ kind: 'FEE', month: '2026-01', amount: cop(20_000) }]);
    expect(view(cardDue(fee, [], [partial], d('2026-03-01')))[0]).toEqual(['FEE', '2026-01', null, '2026-02-15', 6_000n, true]);
    const full = pay(1, d('2026-02-15'), [{ kind: 'FEE', month: '2026-01', amount: cop(26_000) }]);
    expect(view(cardDue(fee, [], [full], d('2026-03-01')))).toHaveLength(1);
    const settled = card({ fee: { kind: 'FIXED_MONTHLY', amount: cop(26_000) }, feesSettledThrough: '2026-01' });
    expect(view(cardDue(settled, [], [], d('2026-03-01')))).toHaveLength(1);
  });

  it('con corte: nada se cobra antes del corte; después del corte, la cuota del extracto', () => {
    const cut = card({ dueDay: 5, cutDay: 20 });
    const purchase = make({ firstDueDate: firstDueDateFor(d('2026-01-10'), 5, 20), dueDayAnchor: 5 });
    expect(cardDue(cut, [purchase], [], d('2026-01-15'))).toEqual([]);
    expect(maxPayment(cut, [purchase], [], d('2026-01-15')).amount).toBe(1_200_000n);
    expect(view(cardDue(cut, [purchase], [], d('2026-01-21')))).toEqual([
      ['INTEREST', 'p1', 1, '2026-02-05', 24_000n, false],
      ['CAPITAL', 'p1', 1, '2026-02-05', 100_000n, false],
    ]);
    // Pagada la cuota 1, entre el pago y el corte siguiente no hay nada por pagar.
    const paid = pay(1, d('2026-02-05'), [inst(1, 24_000, 100_000)]);
    expect(cardDue(cut, [purchase], [paid], d('2026-02-10'))).toEqual([]);
    expect(view(cardDue(cut, [purchase], [paid], d('2026-02-21')))).toEqual([
      ['INTEREST', 'p1', 2, '2026-03-05', 22_000n, false],
      ['CAPITAL', 'p1', 2, '2026-03-05', 100_000n, false],
    ]);
  });

  it('cuotas heredadas pagadas y compras cerradas; otras tarjetas no cuentan', () => {
    const inherited = make({ paidInstallments: 3 });
    const closed = make({ id: 'p2', paidInstallments: 1 }).close(d('2026-03-01'));
    const other = make({ id: 'p3', cardId: 'c2' });
    expect(view(cardDue(card(), [inherited, closed, other], [], d('2026-05-01')))).toEqual([
      ['INTEREST', 'p1', 4, '2026-05-15', 18_000n, false],
      ['CAPITAL', 'p1', 4, '2026-05-15', 100_000n, false],
    ]);
  });
});

describe('desde el primer pago de la tarjeta, lo no pagado cuenta en el interés', () => {
  const other = make({ id: 'p2', amount: 100_000, installments: 1, monthlyRatePpm: 0, purchaseDate: d('2026-01-05') });
  const first = pay(1, d('2026-02-10'), [inst(1, 0, 100_000, 'p2')]);
  const interest2 = (pays: CardPayment[]) =>
    cardDue(card(), [make(), other], pays, d('2026-03-01')).find((i) => i.purchaseId === 'p1' && i.number === 2 && i.kind === 'INTEREST')!.amount.amount;

  it('sin eventos, como hoy (22.000); con un evento y sin pagar la cuota 1, 24.000; pagando 60.000, 23.280', () => {
    expect(interest2([])).toBe(22_000n);
    expect(interest2([first])).toBe(24_000n);
    expect(interest2([first, pay(2, d('2026-02-10'), [inst(1, 24_000, 36_000)])])).toBe(23_280n);
  });
});

describe('maxPayment', () => {
  it('lo vencido y del periodo más el capital pendiente: igual que liquidar hoy', () => {
    const p1 = pay(1, d('2026-02-15'), [inst(1, 24_000, 36_000)]);
    // Capital 1.164.000 + interés de la cuota 2 (23.280).
    expect(maxPayment(card(), [make()], [p1], d('2026-03-01')).amount).toBe(1_187_280n);
  });
  it('incluye el manejo y nada de compras cerradas', () => {
    const fee = card({ fee: { kind: 'FIXED_MONTHLY', amount: cop(26_000) } });
    expect(maxPayment(fee, [make().close(d('2026-01-20'))], [], d('2026-03-01')).amount).toBe(52_000n);
  });
});

describe('cardDebtWithPayments', () => {
  it('sin pagos es igual a cardDebt', () => {
    const ps = [make(), make({ id: 'p2', paidInstallments: 5 }), make({ id: 'p3', paidInstallments: 2 }).close(d('2026-05-01'))];
    expect(cardDebtWithPayments([card()], ps, []).amount).toBe(cardDebt(ps).amount);
  });
  it('resta el capital realmente pagado, también la plata de más', () => {
    const p1 = pay(1, d('2026-02-15'), [inst(1, 24_000, 100_000), { kind: 'EXTRA', purchaseId: 'p1', capital: cop(10_000) }]);
    expect(cardDebtWithPayments([card()], [make()], [p1]).amount).toBe(1_090_000n);
    const partial = pay(1, d('2026-02-15'), [inst(1, 24_000, 36_000)]);
    expect(cardDebtWithPayments([card()], [make()], [partial]).amount).toBe(1_164_000n);
  });
  it('usa el corte de la tarjeta (parcial y luego pago completo en una tarjeta con corte)', () => {
    const cut = card({ dueDay: 5, cutDay: 20 });
    const purchase = make({ firstDueDate: firstDueDateFor(d('2026-01-10'), 5, 20), dueDayAnchor: 5 });
    const a = pay(1, d('2026-02-10'), [inst(1, 24_000, 36_000)]);
    expect(view(cardDue(cut, [purchase], [a], d('2026-02-25')))).toEqual([
      ['CAPITAL', 'p1', 1, '2026-02-05', 64_000n, true],
      ['INTEREST', 'p1', 2, '2026-03-05', 23_280n, false],
      ['CAPITAL', 'p1', 2, '2026-03-05', 100_000n, false],
    ]);
    const b = pay(2, d('2026-02-25'), [inst(1, 0, 64_000), inst(2, 23_280, 100_000)]);
    expect(cardDebtWithPayments([cut], [purchase], [a, b]).amount).toBe(1_000_000n);
  });

  it('rechaza una compra cuya tarjeta no está en la lista', () => {
    expect(() => cardDebtWithPayments([], [make()], [])).toThrow('La compra «Compra» es de una tarjeta que no está en la lista.');
  });

  it('sin compras: cero en la moneda dada', () => {
    expect(cardDebtWithPayments([], [], []).equals(Money.zero('COP'))).toBe(true);
  });
});

describe('cardCommitmentsWithPayments', () => {
  const cards = [
    card({ fee: { kind: 'FIXED_MONTHLY', amount: cop(26_000) } }),
    card({ id: 'c2', name: 'Master', dueDay: 5, cutDay: 20, fee: { kind: 'ON_MOVEMENT', amount: cop(15_000) } }),
  ];
  const purchases = [
    make(),
    make({ id: 'p2', paidInstallments: 4, amount: 1_000_003, installments: 7 }),
    make({ id: 'p3', paidInstallments: 1 }).close(d('2026-03-01')),
    make({ id: 'p4', cardId: 'c2', purchaseDate: d('2026-01-20'), firstDueDate: firstDueDateFor(d('2026-01-20'), 5, 20), installments: 36, monthlyRatePpm: 0 }),
  ];

  it('sin pagos es idéntico a cardCommitments', () => {
    for (const [from, to] of [
      ['2026-01-01', '2026-12-31'],
      ['2026-04-10', '2027-06-30'],
      ['2026-02-15', '2026-02-15'],
    ]) {
      expect(cardCommitmentsWithPayments(cards, purchases, [], d(from), d(to))).toEqual(cardCommitments(cards, purchases, d(from), d(to)));
    }
  });

  it('usa lo que falta de cada cuota y deja lo vencido en `from`', () => {
    const p1 = pay(1, d('2026-02-15'), [inst(1, 24_000, 36_000), { kind: 'FEE', month: '2026-01', amount: cop(26_000) }]);
    const out = cardCommitmentsWithPayments(cards.slice(0, 1), [make()], [p1], d('2026-03-01'), d('2026-03-31'));
    expect(out.map((c) => [c.kind, c.date.toISOString().slice(0, 10), c.amount.amount, c.description])).toEqual([
      ['CARD_INSTALLMENT', '2026-03-01', 64_000n, 'Compra (cuota 1/12)'],
      ['CARD_INSTALLMENT', '2026-03-15', 123_280n, 'Compra (cuota 2/12)'],
      ['CARD_FEE', '2026-03-15', 26_000n, 'Manejo Visa (febrero 2026)'],
    ]);
  });

  it('cada compromiso dice de qué tarjeta es, qué parte es, el interés que aún lleva y si estaba vencido', () => {
    const p1 = pay(1, d('2026-02-15'), [inst(1, 24_000, 36_000), { kind: 'FEE', month: '2026-01', amount: cop(26_000) }]);
    const out = cardCommitmentsWithPayments(cards.slice(0, 1), [make()], [p1], d('2026-03-01'), d('2026-03-31'));
    expect(out.map((c) => [c.card?.cardId, c.card?.part, c.card?.interest.amount, c.card?.overdue])).toEqual([
      // Cuota 1: su interés ya se pagó; solo falta capital y vencía el 15 feb (se fijó en `from`).
      ['c1', 'INSTALLMENT', 0n, true],
      ['c1', 'INSTALLMENT', 23_280n, false],
      ['c1', 'FEE', 0n, false],
    ]);
  });

  it('sin tasa la cuota no lleva interés; la compra de otra tarjeta trae su propia tarjeta', () => {
    const out = cardCommitmentsWithPayments(cards, [purchases[3]!], [], d('2026-03-01'), d('2026-03-31'));
    const installments = out.filter((c) => c.card?.part === 'INSTALLMENT');
    expect(installments.length).toBeGreaterThan(0);
    expect(installments.every((c) => c.card?.cardId === 'c2' && c.card.interest.isZero())).toBe(true);
  });

  it('pagos de otra tarjeta no cambian nada', () => {
    const elsewhere = pay(1, d('2026-02-15'), [{ kind: 'FEE', month: '2026-01', amount: cop(26_000) }], 'c9');
    expect(cardCommitmentsWithPayments(cards, purchases, [elsewhere], d('2026-01-01'), d('2026-06-30'))).toEqual(
      cardCommitments(cards, purchases, d('2026-01-01'), d('2026-06-30')),
    );
  });
});

describe('comisión en lo debido y el pago total (tarjeta nu)', () => {
  it('antes del corte: nada en el pago mínimo; pago total 1.005.000 (como "Por pagar" de Nu)', () => {
    expect(cardDue(nu(), [avance()], [], d('2026-11-10'))).toEqual([]);
    expect(maxPayment(nu(), [avance()], [], d('2026-11-10')).amount).toBe(1_005_000n);
  });

  it('después del corte: comisión 5.000 y capital 125.000 del 18 dic, comisión antes que capital', () => {
    const due = cardDue(nu(), [avance()], [], d('2026-12-01'));
    expect(due.map((i) => [i.kind, i.amount.amount, i.dueDate])).toEqual([
      ['COMMISSION', 5_000n, d('2026-12-18')],
      ['CAPITAL', 125_000n, d('2026-12-18')],
    ]);
    expect(maxPayment(nu(), [avance()], [], d('2026-12-01')).amount).toBe(1_005_000n);
  });

  it('sin día de corte: entra cuando la cuota 1 entra al periodo (el 20 nov sí, el 4 nov no)', () => {
    const sinCorte = nu({ cutDay: undefined });
    expect(cardDue(sinCorte, [avance()], [], d('2026-11-04'))).toEqual([]);
    expect(cardDue(sinCorte, [avance()], [], d('2026-11-20')).reduce((a, i) => a + i.amount.amount, 0n)).toBe(130_000n);
    expect(maxPayment(sinCorte, [avance()], [], d('2026-11-04')).amount).toBe(1_005_000n);
  });

  it('registrada con 2 cuotas pagadas: sin comisión en lo debido, el pago total ni los compromisos', () => {
    const av = avance({ paidInstallments: 2 });
    expect(cardDue(nu(), [av], [], d('2027-01-05')).some((i) => i.kind === 'COMMISSION')).toBe(false);
    expect(maxPayment(nu(), [av], [], d('2027-01-05')).amount).toBe(750_000n);
    expect(cardCommitmentsWithPayments([nu()], [av], [], d('2026-11-10'), d('2027-12-31')).some((c) => c.description.endsWith('(comisión)'))).toBe(false);
  });

  it('con la comisión pagada a medias, lo debido trae solo lo que falta y el pago total no la cuenta dos veces', () => {
    const due = cardDue(nu(), [avance()], [payC(2_000)], d('2026-12-01'));
    expect(due[0]).toMatchObject({ kind: 'COMMISSION', overdue: false });
    expect(due[0]!.amount.amount).toBe(3_000n);
    expect(maxPayment(nu(), [avance()], [payC(2_000)], d('2026-12-01')).amount).toBe(1_003_000n);
  });

  it('Saldo Real: la comisión el 18 dic por 5.000, antes de la cuota 1/8', () => {
    const cs = cardCommitmentsWithPayments([nu()], [avance()], [], d('2026-11-10'), d('2026-12-31'));
    expect(cs.map((c) => [c.description, c.date, c.amount.amount])).toEqual([
      ['Avance a cuenta (comisión)', d('2026-12-18'), 5_000n],
      ['Avance a cuenta (cuota 1/8)', d('2026-12-18'), 125_000n],
    ]);
  });

  it('lo que vence justo en `from` no está vencido', () => {
    const out = cardCommitmentsWithPayments([card({ fee: { kind: 'FIXED_MONTHLY', amount: cop(26_000) } })], [make({ commission: cop(5_000) })], [], d('2026-02-15'), d('2026-02-15'));
    expect(out.map((c) => c.card?.part)).toEqual(['COMMISSION', 'INSTALLMENT', 'FEE']);
    expect(out.map((c) => [c.date.toISOString().slice(0, 10), c.card?.overdue])).toEqual(out.map(() => ['2026-02-15', false]));
  });

  it('la comisión vencida queda en `from` y se marca vencida', () => {
    const cs = cardCommitmentsWithPayments([nu()], [avance()], [], d('2026-12-20'), d('2026-12-31'));
    const commission = cs.find((c) => c.card?.part === 'COMMISSION')!;
    expect([commission.date, commission.amount.amount, commission.card?.overdue]).toEqual([d('2026-12-20'), 5_000n, true]);
  });

  it('la comisión se marca como comisión, sin interés', () => {
    const cs = cardCommitmentsWithPayments([nu()], [avance()], [], d('2026-11-10'), d('2026-12-31'));
    expect(cs.map((c) => [c.card?.part, c.card?.interest.amount, c.card?.overdue])).toEqual([
      ['COMMISSION', 0n, false],
      ['INSTALLMENT', 0n, false],
    ]);
  });

  it('cardCommitments (sin pagos) trae lo mismo, y los pagos de comisión de más se detectan', () => {
    const args = [[nu()], [avance()]] as const;
    expect(cardCommitmentsWithPayments(...args, [], d('2026-11-10'), d('2026-12-31'))).toEqual(cardCommitments(...args, d('2026-11-10'), d('2026-12-31')));
    expect(() => cardCommitmentsWithPayments(...args, [payC(6_000)], d('2026-11-10'), d('2026-12-31'))).toThrow('El pago supera la comisión');
  });

  it('comisión vencida y sin pagar: sale vencida en lo debido y se reparte primero en su fecha (manejo, comisión, interés, capital)', () => {
    const c = card({ fee: { kind: 'FIXED_MONTHLY', amount: cop(26_000) } });
    const p = make({ commission: cop(5_000) });
    const due = cardDue(c, [p], [], d('2026-03-01'));
    expect(view(due).slice(0, 4)).toEqual([
      ['FEE', '2026-01', null, '2026-02-15', 26_000n, true],
      ['COMMISSION', 'p1', null, '2026-02-15', 5_000n, true],
      ['INTEREST', 'p1', 1, '2026-02-15', 24_000n, true],
      ['CAPITAL', 'p1', 1, '2026-02-15', 100_000n, true],
    ]);
    const allocations = allocatePayment(due, cop(26_000 + 5_000 + 24_000 + 1), { purchases: purchaseBalances(c, [p], [], d('2026-03-01')), dueDay: c.dueDay });
    expect(allocations).toEqual([
      { kind: 'FEE', month: '2026-01', amount: cop(26_000) },
      { kind: 'COMMISSION', purchaseId: 'p1', amount: cop(5_000) },
      inst(1, 24_000, 1),
    ]);
  });

  it('comisión con el corte pasado pero que vence después de la próxima fecha de pago: aún no está en lo debido, sí en el pago total', () => {
    // Sin día de corte, el corte de la cuota 1 es la compra (10 ene); vence el 15 mar, después del 15 feb.
    // El pago total también trae el interés de la cuota 1, ya fijado en su corte (24.000).
    const p = make({ commission: cop(5_000), firstDueDate: d('2026-03-15') });
    expect(cardDue(card(), [p], [], d('2026-02-01'))).toEqual([]);
    expect(maxPayment(card(), [p], [], d('2026-02-01')).amount).toBe(1_200_000n + 5_000n + 24_000n);
  });
});

describe('interés ya fijado de una cuota que aún no está en lo debido', () => {
  // Sin día de corte, el corte de la cuota 1 es la compra (3 nov): su interés (20.000) queda fijado ese día,
  // pero vence el 18 dic, después de la próxima fecha de pago (18 nov).
  const c = nu({ cutDay: undefined });
  const av = avance({ monthlyRatePpm: 20_000 });
  const on = d('2026-11-04');

  it('el pago total lo incluye y pagarlo deja la tarjeta sin nada por pagar', () => {
    expect(cardDue(c, [av], [], on)).toEqual([]);
    const max = maxPayment(c, [av], [], on);
    expect(max.amount).toBe(1_000_000n + 5_000n + 20_000n);
    const allocations = allocatePayment(cardDue(c, [av], [], on), max, { purchases: purchaseBalances(c, [av], [], on), dueDay: c.dueDay });
    const pays = [createCardPayment({ id: 'x', cardId: 'c1', seq: 1, paidOn: on, fromAccountId: 'a1', total: max, allocations, transactionIds: [] })];
    expect(maxPayment(c, [av], pays, on).amount).toBe(0n);
    for (const day of ['2026-11-20', '2026-12-18', '2027-01-20', '2027-07-01']) expect(cardDue(c, [av], pays, d(day))).toEqual([]);
  });

  it('con plata de más, el adelanto paga primero ese interés y luego el capital', () => {
    const allocations = allocatePayment([], cop(5_000 + 20_000 + 10_000), { purchases: purchaseBalances(c, [av], [], on), dueDay: c.dueDay });
    expect(allocations).toEqual([{ kind: 'COMMISSION', purchaseId: 'av', amount: cop(5_000) }, inst(1, 20_000, 10_000, 'av')]);
  });
});
