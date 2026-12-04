-- Regra 1 garantida pelo próprio banco: um médico não pode ter duas consultas
-- AGENDADAS cujos intervalos de 30 min se sobreponham.
--
-- A verificação no service continua existindo (para dar a mensagem de erro amigável),
-- mas sozinha ela não basta: duas requisições simultâneas podiam passar juntas
-- pela verificação antes de qualquer uma gravar. Com a exclusion constraint,
-- o PostgreSQL recusa a segunda gravação (erro 23P01) mesmo nesse caso.
--
-- O intervalo é [início, início + 30 min): fechado no início e aberto no fim,
-- então consultas exatamente 30 min uma da outra não conflitam.
-- O Prisma não representa exclusion constraints no schema.prisma; ela existe só aqui.

-- Permite usar "=" (medico_id) junto com "&&" (sobreposição de intervalos) num índice GiST
CREATE EXTENSION IF NOT EXISTS btree_gist;

ALTER TABLE "consultas"
  ADD CONSTRAINT "consultas_sem_conflito_medico"
  EXCLUDE USING gist (
    "medico_id" WITH =,
    tsrange("data_hora", "data_hora" + interval '30 minutes') WITH &&
  )
  WHERE ("status" = 'AGENDADA');
