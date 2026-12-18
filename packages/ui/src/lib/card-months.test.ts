import { describe, expect, it } from 'vitest';
import { lineText, monthBarLabel, monthName12, paymentDay } from './card-months';

const TODAY = '2026-12-18';
const line = { kind: 'CAPITAL' as const, amount: '1', overdue: false, dueDate: '2027-01-18', description: 'Silla', installment: { number: 1, count: 5 }, feeMonth: null };

describe('meses y fechas', () => {
  it('el año solo se dice de 12 meses en adelante, cuando el nombre ya se repite', () => {
    expect(monthName12('2027-01', TODAY)).toBe('Enero');
    expect(monthName12('2027-11', TODAY)).toBe('Noviembre');
    expect(monthName12('2027-12', TODAY)).toBe('Diciembre de 2027');
    expect(paymentDay('2027-01-18', TODAY)).toBe('18 ene');
    expect(paymentDay('2028-01-18', TODAY)).toBe('18 ene 2028');
    expect(paymentDay('2026-11-18', TODAY)).toBe('18 nov');
    expect(paymentDay('2025-11-18', TODAY)).toBe('18 nov 2025');
  });

  it('la barra se lee completa: mes, valor, lo vencido o que no hay pagos', () => {
    expect(monthBarLabel({ month: '2027-01', total: '184500', overdue: '0' }, TODAY)).toBe('Enero, más o menos $184.500');
    expect(monthBarLabel({ month: '2027-01', total: '184500', overdue: '50000' }, TODAY)).toBe('Enero, más o menos $184.500, incluye $50.000 vencidos');
    expect(monthBarLabel({ month: '2028-02', total: '0', overdue: '0' }, TODAY)).toBe('Febrero de 2028, sin pagos');
  });
});

describe('lineText', () => {
  it('cada línea dice qué es y, si venció o va en otra fecha, cuándo', () => {
    const on = '2027-01-18';
    expect(lineText(line, on, TODAY)).toEqual({ label: 'Silla', detail: 'cuota 1 de 5' });
    expect(lineText({ ...line, overdue: true, dueDate: '2026-12-01' }, on, TODAY)).toEqual({ label: 'Silla', detail: 'cuota 1 de 5, venció el 1 dic' });
    expect(lineText({ ...line, dueDate: '2027-01-10' }, on, TODAY)).toEqual({ label: 'Silla', detail: 'cuota 1 de 5, vence el 10 ene' });
    expect(lineText({ ...line, kind: 'COMMISSION', installment: null }, on, TODAY)).toEqual({ label: 'Silla', detail: 'comisión' });
    expect(lineText({ ...line, kind: 'INTEREST', dueDate: null, description: null, installment: null }, on, TODAY)).toEqual({ label: 'Intereses (estimado)', detail: null });
    expect(lineText({ ...line, kind: 'INTEREST', overdue: true, dueDate: null, description: null, installment: null }, on, TODAY)).toEqual({ label: 'Intereses vencidos', detail: null });
    expect(lineText({ ...line, kind: 'FEE', description: null, installment: null, feeMonth: '2026-12' }, on, TODAY)).toEqual({ label: 'Cuota de manejo', detail: 'diciembre' });
  });
});
