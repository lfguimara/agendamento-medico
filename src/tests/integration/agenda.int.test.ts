import request from 'supertest';
import { app } from '../../app';
import { prisma } from '../../lib/prisma';
import { diaDaSemana } from '../../shared/utils/fusoHorario';
import {
  criarConsultaNoBanco,
  criarMedico,
  criarPaciente,
  dataLocalDaquiADias,
  emDias,
  idInexistente,
} from '../helpers/db';

type Medico = Awaited<ReturnType<typeof criarMedico>>;

describe('Agenda do médico', () => {
  let medico: Medico;

  beforeEach(async () => {
    medico = await criarMedico();
  });

  const url = (caminho: string) => `/medicos/${medico.id}${caminho}`;

  describe('horários de atendimento', () => {
    it('cria, lista (por dia e hora) e remove faixas', async () => {
      const tarde = await request(app).post(url('/horarios')).send({ diaSemana: 1, inicio: '13:00', fim: '17:00' });
      const manha = await request(app).post(url('/horarios')).send({ diaSemana: 1, inicio: '08:00', fim: '12:00' });
      await request(app).post(url('/horarios')).send({ diaSemana: 0, inicio: '09:00', fim: '11:00' });

      expect(tarde.status).toBe(201);
      expect(tarde.body).toMatchObject({ medicoId: medico.id, diaSemana: 1, inicio: '13:00', fim: '17:00' });

      const lista = await request(app).get(url('/horarios'));
      expect(lista.status).toBe(200);
      expect(lista.body.map((h: { diaSemana: number; inicio: string }) => `${h.diaSemana} ${h.inicio}`)).toEqual([
        '0 09:00',
        '1 08:00',
        '1 13:00',
      ]);

      const remocao = await request(app).delete(url(`/horarios/${manha.body.id}`));
      expect(remocao.status).toBe(204);
      expect(await prisma.horarioAtendimento.count({ where: { medicoId: medico.id } })).toBe(2);
    });

    it('aceita "24:00" como fim', async () => {
      const res = await request(app).post(url('/horarios')).send({ diaSemana: 5, inicio: '18:00', fim: '24:00' });

      expect(res.status).toBe(201);
    });

    it('retorna 409 para faixa sobreposta no mesmo dia', async () => {
      await request(app).post(url('/horarios')).send({ diaSemana: 1, inicio: '08:00', fim: '12:00' });

      const res = await request(app).post(url('/horarios')).send({ diaSemana: 1, inicio: '11:30', fim: '13:00' });

      expect(res.status).toBe(409);
    });

    it.each([
      [{ diaSemana: 7, inicio: '08:00', fim: '12:00' }, 'diaSemana'],
      [{ diaSemana: 1, inicio: '8h', fim: '12:00' }, 'inicio'],
      [{ diaSemana: 1, inicio: '12:00', fim: '08:00' }, 'fim'],
    ])('retorna 400 para dados inválidos: %j', async (dados, campo) => {
      const res = await request(app).post(url('/horarios')).send(dados);

      expect(res.status).toBe(400);
      expect(res.body.detalhes.map((d: { campo: string }) => d.campo)).toContain(campo);
    });

    it('retorna 404 para médico inexistente e para faixa de outro médico', async () => {
      const outro = await criarMedico();
      const faixa = await request(app).post(`/medicos/${outro.id}/horarios`).send({ diaSemana: 1, inicio: '08:00', fim: '12:00' });

      expect((await request(app).get(`/medicos/${idInexistente()}/horarios`)).status).toBe(404);
      expect((await request(app).delete(url(`/horarios/${faixa.body.id}`))).status).toBe(404);
    });
  });

  describe('bloqueios', () => {
    it('cria, lista e remove bloqueios', async () => {
      const res = await request(app)
        .post(url('/bloqueios'))
        .send({ inicio: emDias(5, '08:00').toISOString(), fim: emDias(5, '18:00').toISOString(), motivo: 'Congresso' });

      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({ medicoId: medico.id, motivo: 'Congresso' });

      const lista = await request(app).get(url('/bloqueios'));
      expect(lista.body).toHaveLength(1);

      expect((await request(app).delete(url(`/bloqueios/${res.body.id}`))).status).toBe(204);
      expect(await prisma.bloqueioAgenda.count()).toBe(0);
    });

    it('retorna 409 quando há consulta agendada no período', async () => {
      const paciente = await criarPaciente();
      await criarConsultaNoBanco({ pacienteId: paciente.id, medicoId: medico.id, dataHora: emDias(5, '10:00') });

      const res = await request(app)
        .post(url('/bloqueios'))
        .send({ inicio: emDias(5, '08:00').toISOString(), fim: emDias(5, '12:00').toISOString() });

      expect(res.status).toBe(409);
    });

    it('retorna 400 quando o fim é antes do início', async () => {
      const res = await request(app)
        .post(url('/bloqueios'))
        .send({ inicio: emDias(5, '12:00').toISOString(), fim: emDias(5, '08:00').toISOString() });

      expect(res.status).toBe(400);
    });
  });

  describe('GET /medicos/:id/disponibilidade', () => {
    const DIAS = 3;
    const data = () => dataLocalDaquiADias(DIAS);

    beforeEach(async () => {
      await prisma.horarioAtendimento.create({
        data: { medicoId: medico.id, diaSemana: diaDaSemana(data()), inicio: '08:00', fim: '10:00' },
      });
    });

    const horas = (res: request.Response) => res.body.horarios.map((h: { hora: string }) => h.hora);

    it('lista os horários livres do dia em consultas de 30 min', async () => {
      const res = await request(app).get(url('/disponibilidade')).query({ data: data() });

      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ data: data(), fusoHorario: 'America/Sao_Paulo', duracaoMinutos: 30 });
      expect(horas(res)).toEqual(['08:00', '08:30', '09:00', '09:30']);
      expect(res.body.horarios[0].dataHora).toBe(emDias(DIAS, '08:00').toISOString());
    });

    it('tira horários ocupados e bloqueados', async () => {
      const paciente = await criarPaciente();
      await criarConsultaNoBanco({ pacienteId: paciente.id, medicoId: medico.id, dataHora: emDias(DIAS, '08:30') });
      await prisma.bloqueioAgenda.create({
        data: { medicoId: medico.id, inicio: emDias(DIAS, '09:30'), fim: emDias(DIAS, '10:00') },
      });

      const res = await request(app).get(url('/disponibilidade')).query({ data: data() });

      expect(horas(res)).toEqual(['08:00', '09:00']);
    });

    it('todo horário oferecido pode ser agendado', async () => {
      const paciente = await criarPaciente();
      const livres = await request(app).get(url('/disponibilidade')).query({ data: data() });

      for (const { dataHora } of livres.body.horarios) {
        const res = await request(app).post('/consultas').send({ pacienteId: paciente.id, medicoId: medico.id, dataHora });
        expect(res.status).toBe(201);
      }

      const depois = await request(app).get(url('/disponibilidade')).query({ data: data() });
      expect(depois.body.horarios).toEqual([]);
    });

    it('retorna lista vazia em dia sem atendimento', async () => {
      const res = await request(app).get(url('/disponibilidade')).query({ data: dataLocalDaquiADias(DIAS + 1) });

      expect(res.body.horarios).toEqual([]);
    });

    it('retorna 400 sem data ou com data inválida', async () => {
      expect((await request(app).get(url('/disponibilidade'))).status).toBe(400);
      expect((await request(app).get(url('/disponibilidade')).query({ data: '10/12/2026' })).status).toBe(400);
    });
  });

  describe('regras no agendamento', () => {
    let paciente: Awaited<ReturnType<typeof criarPaciente>>;
    const agendar = (dataHora: Date) =>
      request(app).post('/consultas').send({ pacienteId: paciente.id, medicoId: medico.id, dataHora: dataHora.toISOString() });

    beforeEach(async () => {
      paciente = await criarPaciente();
      await prisma.horarioAtendimento.create({
        data: { medicoId: medico.id, diaSemana: diaDaSemana(dataLocalDaquiADias(3)), inicio: '08:00', fim: '12:00' },
      });
    });

    // Regra 8
    it.each(['07:30', '11:45', '14:00'])('retorna 400 fora do expediente (%s)', async (hora) => {
      const res = await agendar(emDias(3, hora));

      expect(res.status).toBe(400);
      expect(res.body).toEqual({ erro: 'Horário fora do expediente do médico' });
    });

    it('retorna 400 em dia sem atendimento', async () => {
      const res = await agendar(emDias(4, '09:00'));

      expect(res.status).toBe(400);
    });

    it('aceita a última consulta da faixa (11:30-12:00)', async () => {
      expect((await agendar(emDias(3, '11:30'))).status).toBe(201);
    });

    // Regra 9
    it('retorna 400 dentro de um bloqueio', async () => {
      await prisma.bloqueioAgenda.create({
        data: { medicoId: medico.id, inicio: emDias(3, '09:00'), fim: emDias(3, '10:00') },
      });

      const res = await agendar(emDias(3, '09:45'));

      expect(res.status).toBe(400);
      expect(res.body).toEqual({ erro: 'Médico indisponível nesse horário' });
    });
  });

  it('remover o médico remove também a agenda dele', async () => {
    await prisma.horarioAtendimento.create({ data: { medicoId: medico.id, diaSemana: 1, inicio: '08:00', fim: '12:00' } });

    expect((await request(app).delete(`/medicos/${medico.id}`)).status).toBe(204);
    expect(await prisma.horarioAtendimento.count()).toBe(0);
  });
});
