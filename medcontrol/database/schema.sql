-- MedControl: esquema do banco de dados (SQLite)
-- Datas e horas ficam em texto no horário local do app:
--   data      'YYYY-MM-DD'
--   horario   'HH:MM'
--   data_hora 'YYYY-MM-DD HH:MM'

PRAGMA foreign_keys = ON;

-- Contas de usuário. A senha nunca é guardada em texto puro (scrypt + salt).
CREATE TABLE IF NOT EXISTS usuarios (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  nome        TEXT NOT NULL,
  usuario     TEXT NOT NULL UNIQUE COLLATE NOCASE,
  email       TEXT NOT NULL,
  telefone    TEXT NOT NULL DEFAULT '',
  senha_hash  TEXT NOT NULL,
  criado_em   TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Sessões de login (guardamos só o hash do token que vai no cookie).
CREATE TABLE IF NOT EXISTS sessoes (
  token_hash  TEXT PRIMARY KEY,
  usuario_id  INTEGER NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
  criado_em   TEXT NOT NULL DEFAULT (datetime('now')),
  expira_em   TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessoes_usuario ON sessoes(usuario_id);

-- Tela "Vacinas": vencidas, em pendência e agendadas.
CREATE TABLE IF NOT EXISTS vacinas (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  usuario_id      INTEGER NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
  nome            TEXT NOT NULL,
  local           TEXT NOT NULL DEFAULT '',
  status          TEXT NOT NULL CHECK (status IN ('vencida', 'pendente', 'agendada')),
  data_prevista   TEXT,
  criado_em       TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_vacinas_usuario ON vacinas(usuario_id, status);

-- Tela "Medicamentos": o remédio em si...
CREATE TABLE IF NOT EXISTS medicamentos (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  usuario_id  INTEGER NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
  nome        TEXT NOT NULL,
  finalidade  TEXT NOT NULL DEFAULT '',   -- ex.: pressão, colesterol
  criado_em   TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_medicamentos_usuario ON medicamentos(usuario_id);

-- ...e os horários diários em que deve ser tomado.
CREATE TABLE IF NOT EXISTS lembretes (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  medicamento_id  INTEGER NOT NULL REFERENCES medicamentos(id) ON DELETE CASCADE,
  horario         TEXT NOT NULL CHECK (horario GLOB '[0-2][0-9]:[0-5][0-9]'),
  UNIQUE (medicamento_id, horario)
);

-- Registro de cada dose tomada (uma por lembrete por dia).
CREATE TABLE IF NOT EXISTS tomadas (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  lembrete_id INTEGER NOT NULL REFERENCES lembretes(id) ON DELETE CASCADE,
  data        TEXT NOT NULL,
  tomado_em   TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (lembrete_id, data)
);

-- Tela "Consultas". "Vencida" = agendada com data/hora já passada (calculado na consulta).
CREATE TABLE IF NOT EXISTS consultas (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  usuario_id  INTEGER NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
  medico      TEXT NOT NULL,
  local       TEXT NOT NULL DEFAULT '',
  data_hora   TEXT NOT NULL CHECK (data_hora GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]-[0-3][0-9] [0-2][0-9]:[0-5][0-9]'),
  status      TEXT NOT NULL DEFAULT 'agendada' CHECK (status IN ('agendada', 'realizada', 'cancelada')),
  criado_em   TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_consultas_usuario ON consultas(usuario_id, data_hora);

-- Botão de sino de cada página (notificações ligadas/desligadas por usuário).
CREATE TABLE IF NOT EXISTS preferencias_notificacao (
  usuario_id  INTEGER NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
  pagina      TEXT NOT NULL CHECK (pagina IN ('vacinas', 'remedios', 'consultas')),
  ativa       INTEGER NOT NULL DEFAULT 0 CHECK (ativa IN (0, 1)),
  PRIMARY KEY (usuario_id, pagina)
);
