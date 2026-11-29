import { fileURLToPath } from 'node:url';
import { db, transacao } from './db.js';
import { hashSenha } from './auth.js';
import { agora, somarDias } from './tempo.js';

export const PAGINAS = ['vacinas', 'remedios', 'consultas'];

/** Cria o usuário com suas 3 preferências de notificação. Retorna o id. */
export function criarUsuario({ nome, usuario, email, telefone = '', senha }) {
  return transacao(() => {
    const r = db
      .prepare('INSERT INTO usuarios (nome, usuario, email, telefone, senha_hash) VALUES (?, ?, ?, ?, ?)')
      .run(nome, usuario, email, telefone, hashSenha(senha));
    const id = Number(r.lastInsertRowid);
    const ins = db.prepare('INSERT INTO preferencias_notificacao (usuario_id, pagina) VALUES (?, ?)');
    PAGINAS.forEach((p) => ins.run(id, p));
    return id;
  });
}

/** Conta padrão do sistema + dados de exemplo (os mesmos da versão estática). */
export function semear() {
  if (db.prepare('SELECT 1 FROM usuarios WHERE usuario = ?').get('medcontrol')) {
    console.log('Conta padrão já existe, nada a fazer.');
    return;
  }

  transacao(() => {
    const uid = criarUsuario({
      nome: 'Carlos',
      usuario: 'medcontrol',
      email: '',
      telefone: '',
      senha: 'saude2026'
    });
    const hoje = agora().data;

    db.prepare('INSERT INTO vacinas (usuario_id, nome, local, status, data_prevista) VALUES (?, ?, ?, ?, ?)')
      .run(uid, 'Vacina contra o HPV', 'Unidades Básicas de Saúde', 'agendada', somarDias(hoje, 7));

    const medicamento = db.prepare('INSERT INTO medicamentos (usuario_id, nome, finalidade) VALUES (?, ?, ?)');
    const lembrete = db.prepare('INSERT INTO lembretes (medicamento_id, horario) VALUES (?, ?)');
    [
      ['Losartana', 'pressão', '08:00'],
      ['Anti-inflamatório', '', '14:00'],
      ['Remédio do colesterol', 'colesterol', '20:00']
    ].forEach(([nome, finalidade, horario]) => {
      const mid = Number(medicamento.run(uid, nome, finalidade).lastInsertRowid);
      lembrete.run(mid, horario);
    });

    db.prepare('INSERT INTO consultas (usuario_id, medico, local, data_hora) VALUES (?, ?, ?, ?)')
      .run(uid, 'Dr. Renato Alves', 'Centro Médico Vida', `${somarDias(hoje, 2)} 14:30`);
  });

  console.log('Conta padrão criada: usuário "medcontrol" / senha "saude2026"');
}

/** Cria o administrador (padrão: admin / admin2026). Defina ADMIN_SENHA para usar outra senha. */
export function garantirAdmin() {
  const nova = process.env.ADMIN_SENHA;
  const admin = db.prepare('SELECT id FROM usuarios WHERE is_admin = 1').get();
  if (admin) {
    if (nova) db.prepare('UPDATE usuarios SET senha_hash = ? WHERE id = ?').run(hashSenha(nova), admin.id);
    return;
  }
  if (db.prepare('SELECT 1 FROM usuarios WHERE usuario = ?').get('admin')) {
    console.log('Já existe um usuário comum chamado "admin"; o administrador não foi criado.');
    return;
  }
  const id = criarUsuario({ nome: 'Administrador', usuario: 'admin', email: '', senha: nova || 'admin2026' });
  db.prepare('UPDATE usuarios SET is_admin = 1 WHERE id = ?').run(id);
}

// Execução direta: node src/seed.js [--reset]
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.argv.includes('--reset')) {
    // Apaga todos os usuários (e, em cascata, todos os dados deles) e recria os exemplos
    db.exec('DELETE FROM usuarios');
    console.log('Todos os dados foram apagados.');
  }
  semear();
}
