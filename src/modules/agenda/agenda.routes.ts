import { Router } from 'express';
import { agendaController } from './agenda.controller';

// Montado em /medicos/:id; mergeParams deixa o :id do médico visível aqui
export const agendaRoutes = Router({ mergeParams: true });

agendaRoutes.get('/horarios', agendaController.listarHorarios);
agendaRoutes.post('/horarios', agendaController.criarHorario);
agendaRoutes.delete('/horarios/:horarioId', agendaController.removerHorario);

agendaRoutes.get('/bloqueios', agendaController.listarBloqueios);
agendaRoutes.post('/bloqueios', agendaController.criarBloqueio);
agendaRoutes.delete('/bloqueios/:bloqueioId', agendaController.removerBloqueio);

agendaRoutes.get('/disponibilidade', agendaController.disponibilidade);
