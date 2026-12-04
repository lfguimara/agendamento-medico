import { z } from 'zod';
import { paraMinutos } from '../../shared/utils/fusoHorario';

// "HH:MM" de 00:00 a 23:59, e também "24:00" (só faz sentido como fim)
const hora = z
  .string()
  .regex(/^(([01]\d|2[0-3]):[0-5]\d|24:00)$/, 'Hora deve estar no formato HH:MM');

const dataHora = z.iso
  .datetime({ offset: true, message: 'Data/hora deve estar no formato ISO 8601' })
  .transform((valor) => new Date(valor));

export const criarHorarioSchema = z
  .object({
    diaSemana: z.int('diaSemana deve ser um inteiro').min(0, 'diaSemana vai de 0 (domingo) a 6 (sábado)').max(6, 'diaSemana vai de 0 (domingo) a 6 (sábado)'),
    inicio: hora,
    fim: hora,
  })
  .refine((h) => paraMinutos(h.fim) > paraMinutos(h.inicio), {
    message: 'fim deve ser depois do início',
    path: ['fim'],
  });

export const criarBloqueioSchema = z
  .object({
    inicio: dataHora,
    fim: dataHora,
    motivo: z.string().trim().max(200, 'Motivo deve ter no máximo 200 caracteres').optional(),
  })
  .refine((b) => b.fim.getTime() > b.inicio.getTime(), {
    message: 'fim deve ser depois do início',
    path: ['fim'],
  });

export const disponibilidadeQuerySchema = z.object({
  data: z.iso.date('data deve estar no formato YYYY-MM-DD'),
});

export const medicoIdParamSchema = z.object({ id: z.uuid('ID inválido') });

export const horarioParamSchema = medicoIdParamSchema.extend({
  horarioId: z.uuid('horarioId inválido'),
});

export const bloqueioParamSchema = medicoIdParamSchema.extend({
  bloqueioId: z.uuid('bloqueioId inválido'),
});

export type CriarHorarioDTO = z.infer<typeof criarHorarioSchema>;
export type CriarBloqueioDTO = z.infer<typeof criarBloqueioSchema>;
