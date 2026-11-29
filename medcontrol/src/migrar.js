/** Ajusta o banco para os campos que as telas usam. Não apaga dados e pode rodar várias vezes. */
export function migrar(db) {
  const colunas = (tabela) => db.prepare(`PRAGMA table_info(${tabela})`).all().map((c) => c.name);
  const sqlDe = (tabela) => db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?").get(tabela).sql;
  const adicionar = (tabela, coluna, tipo) => {
    if (!colunas(tabela).includes(coluna)) db.exec(`ALTER TABLE ${tabela} ADD COLUMN ${coluna} ${tipo}`);
  };

  // O SQLite não altera um CHECK: é preciso recriar a tabela e copiar os dados.
  const aceitarStatus = (tabela, antigo, novo) => {
    const sql = sqlDe(tabela);
    if (sql.includes(`'${novo}'`)) return;
    const criar = sql
      .replace(new RegExp(`CREATE TABLE\\s+"?${tabela}"?`), `CREATE TABLE ${tabela}_nova`)
      .replace(`'${antigo}')`, `'${antigo}', '${novo}')`);
    if (!criar.includes(`'${novo}'`)) throw new Error(`Não foi possível ajustar a tabela ${tabela}.`);
    const indices = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'index' AND tbl_name = ? AND sql IS NOT NULL").all(tabela);
    db.exec('BEGIN');
    try {
      db.exec(criar);
      db.exec(`INSERT INTO ${tabela}_nova SELECT * FROM ${tabela}`);
      db.exec(`DROP TABLE ${tabela}`);
      db.exec(`ALTER TABLE ${tabela}_nova RENAME TO ${tabela}`);
      indices.forEach((i) => db.exec(i.sql));
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  };

  aceitarStatus('vacinas', 'agendada', 'aplicada');
  aceitarStatus('consultas', 'cancelada', 'vencida');

  adicionar('usuarios', 'foto', 'TEXT');
  adicionar('usuarios', 'is_admin', 'INTEGER NOT NULL DEFAULT 0');
  adicionar('usuarios', 'termos_aceitos_em', 'TEXT');
  adicionar('vacinas', 'dose', "TEXT NOT NULL DEFAULT ''");
  adicionar('medicamentos', 'dosagem', "TEXT NOT NULL DEFAULT ''");
  adicionar('medicamentos', 'observacoes', "TEXT NOT NULL DEFAULT ''");
  adicionar('consultas', 'especialidade', "TEXT NOT NULL DEFAULT ''");
  adicionar('consultas', 'observacoes', "TEXT NOT NULL DEFAULT ''");

  db.exec(`CREATE TABLE IF NOT EXISTS avisos (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    usuario_id  INTEGER NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
    modulo      TEXT NOT NULL CHECK (modulo IN ('vacinas', 'remedios', 'consultas')),
    mensagem    TEXT NOT NULL,
    criado_em   TEXT NOT NULL DEFAULT (datetime('now'))
  )`);
}
