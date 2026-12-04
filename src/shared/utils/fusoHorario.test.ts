import { diaDaSemana, instanteLocal, paraHora, paraMinutos, partesLocais } from './fusoHorario';

describe('fusoHorario', () => {
  describe('partesLocais', () => {
    it('converte um instante UTC para data, dia da semana e hora de São Paulo (-03:00)', () => {
      // 02:30 UTC de segunda = 23:30 de domingo em São Paulo
      const partes = partesLocais(new Date('2026-11-02T02:30:00Z'), 'America/Sao_Paulo');

      expect(partes).toEqual({ data: '2026-11-01', diaSemana: 0, minutosDoDia: 23 * 60 + 30 });
    });

    it('respeita outro fuso', () => {
      expect(partesLocais(new Date('2026-11-02T02:30:00Z'), 'UTC')).toMatchObject({
        data: '2026-11-02',
        diaSemana: 1,
      });
    });

    it('meia-noite local é 0 minutos (não 24:00)', () => {
      expect(partesLocais(new Date('2026-11-02T03:00:00Z'), 'America/Sao_Paulo').minutosDoDia).toBe(0);
    });
  });

  describe('instanteLocal', () => {
    it('converte data + hora local de São Paulo para UTC', () => {
      expect(instanteLocal('2026-12-10', paraMinutos('08:30'), 'America/Sao_Paulo').toISOString()).toBe(
        '2026-12-10T11:30:00.000Z',
      );
    });

    it('lida com horário de verão (Nova York, antes e depois da troca)', () => {
      expect(instanteLocal('2026-03-07', 9 * 60, 'America/New_York').toISOString()).toBe('2026-03-07T14:00:00.000Z');
      expect(instanteLocal('2026-03-09', 9 * 60, 'America/New_York').toISOString()).toBe('2026-03-09T13:00:00.000Z');
    });

    it('é o inverso de partesLocais', () => {
      const instante = instanteLocal('2026-12-10', 14 * 60, 'America/Sao_Paulo');

      expect(partesLocais(instante, 'America/Sao_Paulo')).toMatchObject({ data: '2026-12-10', minutosDoDia: 14 * 60 });
    });
  });

  it('diaDaSemana: 0 = domingo, 6 = sábado', () => {
    expect(diaDaSemana('2026-11-01')).toBe(0);
    expect(diaDaSemana('2026-11-07')).toBe(6);
  });

  it('paraMinutos e paraHora convertem nos dois sentidos', () => {
    expect(paraMinutos('08:30')).toBe(510);
    expect(paraMinutos('24:00')).toBe(1440);
    expect(paraHora(510)).toBe('08:30');
    expect(paraHora(0)).toBe('00:00');
  });
});
