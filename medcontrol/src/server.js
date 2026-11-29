import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { db, transacao } from './db.js';
import { hashSenha, verificarSenha, novoToken, hashToken } from './auth.js';
import { agora } from './tempo.js';
import { criarUsuario, semear, garantirAdmin, PAGINAS } from './seed.js';

const raiz = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const PUBLIC = path.join(raiz, 'public');
const SESSAO_DIAS = 7;

class HttpError extends Error {
  constructor(status, mensagem) {
    super(mensagem);
    this.status = status;
  }
}
const erro = (status, msg) => new HttpError(status, msg);

/* ---------- Validação ---------- */
const emailValido = (e) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);
const txt = (v, max = 200) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const dataValida = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s));
const horaValida = (s) => /^([01]\d|2[0-3]):[0-5]\d$/.test(s);

/* ---------- Limite de tentativas de login (em memória, por IP) ---------- */
const tentativas = new Map();
const JANELA_MS = 15 * 60 * 1000;
const MAX_FALHAS = 10;
function bloqueado(ip) {
  const t = tentativas.get(ip);
  if (!t) return false;
  if (Date.now() - t.inicio > JANELA_MS) { tentativas.delete(ip); return false; }
  return t.falhas >= MAX_FALHAS;
}
function registrarFalha(ip) {
  const t = tentativas.get(ip);
  if (!t || Date.now() - t.inicio > JANELA_MS) tentativas.set(ip, { inicio: Date.now(), falhas: 1 });
  else t.falhas++;
}

/* ---------- Rotas ---------- */
const rotas = [];
function rota(metodo, padrao, handler, { auth = true } = {}) {
  const re = new RegExp('^' + padrao.replace(/:(\w+)/g, '(?<$1>[^/]+)') + '$');
  rotas.push({ metodo, re, handler, auth });
}

const usuarioPublico = (u) => ({ id: u.id, nome: u.nome, usuario: u.usuario, email: u.email, telefone: u.telefone, foto: u.foto });
const buscarUsuario = (id) =>
  usuarioPublico(db.prepare('SELECT id, nome, usuario, email, telefone, foto FROM usuarios WHERE id = ?').get(id));

function abrirSessao(res, usuarioId) {
  const token = novoToken();
  db.prepare("INSERT INTO sessoes (token_hash, usuario_id, expira_em) VALUES (?, ?, datetime('now', ?))")
    .run(hashToken(token), usuarioId, `+${SESSAO_DIAS} days`);
  const maxAge = SESSAO_DIAS * 86400;
  const seguro = process.env.COOKIE_SECURE === '1' ? '; Secure' : '';
  res.setHeader('Set-Cookie', `sid=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAge}${seguro}`);
}

/* --- Autenticação --- */
rota('POST', '/api/cadastro', ({ body, res }) => {
  const nome = txt(body.nome, 120);
  const usuario = txt(body.usuario, 40);
  const email = txt(body.email, 160);
  const telefone = txt(body.telefone, 30);
  const senha = typeof body.senha === 'string' ? body.senha : '';
  const confirmar = typeof body.confirmar === 'string' ? body.confirmar : '';

  if (!nome || !usuario || !email || !senha || !confirmar)
    throw erro(400, 'Preencha todos os campos obrigatórios. Só o telefone é opcional.');
  if (!emailValido(email)) throw erro(400, 'Digite um e-mail válido.');
  if (senha.length < 6) throw erro(400, 'A senha deve ter pelo menos 6 caracteres.');
  if (senha !== confirmar) throw erro(400, 'As senhas não coincidem.');
  if (db.prepare('SELECT 1 FROM usuarios WHERE usuario = ?').get(usuario))
    throw erro(409, 'Esse usuário já existe. Escolha outro.');

  criarUsuario({ nome, usuario, email, telefone, senha });
  res.statusCode = 201;
  return { ok: true };
}, { auth: false });

function entrar({ body, res, ip }, admin) {
  if (bloqueado(ip)) throw erro(429, 'Muitas tentativas. Aguarde alguns minutos e tente de novo.');
  const usuario = txt(body.usuario, 40);
  const senha = typeof body.senha === 'string' ? body.senha : '';
  const u = db.prepare('SELECT * FROM usuarios WHERE usuario = ?').get(usuario);
  if (!u || !!u.is_admin !== admin || !verificarSenha(senha, u.senha_hash)) {
    registrarFalha(ip);
    throw erro(401, 'Usuário ou senha incorretos.');
  }
  tentativas.delete(ip);
  if (body.termos === true)
    db.prepare("UPDATE usuarios SET termos_aceitos_em = datetime('now') WHERE id = ?").run(u.id);
  abrirSessao(res, u.id);
  return usuarioPublico(u);
}
rota('POST', '/api/login', (ctx) => entrar(ctx, false), { auth: false });
rota('POST', '/api/admin/login', (ctx) => entrar(ctx, true), { auth: false });

rota('POST', '/api/logout', ({ res, tokenHash }) => {
  if (tokenHash) db.prepare('DELETE FROM sessoes WHERE token_hash = ?').run(tokenHash);
  res.setHeader('Set-Cookie', 'sid=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0');
  return { ok: true };
}, { auth: false });

rota('GET', '/api/me', ({ usuario }) => buscarUsuario(usuario.id));

/* --- Perfil --- */
rota('PUT', '/api/me/email', ({ body, usuario }) => {
  const email = txt(body.email, 160);
  if (!emailValido(email)) throw erro(400, 'Digite um e-mail válido.');
  db.prepare('UPDATE usuarios SET email = ? WHERE id = ?').run(email, usuario.id);
  return buscarUsuario(usuario.id);
});

rota('PUT', '/api/me/telefone', ({ body, usuario }) => {
  const telefone = txt(body.telefone, 30);
  if (!telefone) throw erro(400, 'Digite um telefone.');
  db.prepare('UPDATE usuarios SET telefone = ? WHERE id = ?').run(telefone, usuario.id);
  return buscarUsuario(usuario.id);
});

rota('PUT', '/api/me/senha', ({ body, usuario, tokenHash }) => {
  const atual = typeof body.senha_atual === 'string' ? body.senha_atual : '';
  const nova = typeof body.nova_senha === 'string' ? body.nova_senha : '';
  const confirmar = typeof body.confirmar === 'string' ? body.confirmar : '';
  const u = db.prepare('SELECT senha_hash FROM usuarios WHERE id = ?').get(usuario.id);

  if (!verificarSenha(atual, u.senha_hash)) throw erro(400, 'A senha atual está incorreta.');
  if (nova.length < 6) throw erro(400, 'A nova senha deve ter pelo menos 6 caracteres.');
  if (nova === atual) throw erro(400, 'A nova senha deve ser diferente da atual.');
  if (nova !== confirmar) throw erro(400, 'As novas senhas não coincidem.');

  transacao(() => {
    db.prepare('UPDATE usuarios SET senha_hash = ? WHERE id = ?').run(hashSenha(nova), usuario.id);
    // encerra as outras sessões abertas desta conta
    db.prepare('DELETE FROM sessoes WHERE usuario_id = ? AND token_hash <> ?').run(usuario.id, tokenHash);
  });
  return { ok: true };
});

rota('PUT', '/api/me/foto', ({ body, usuario }) => {
  const foto = body.foto;
  if (foto !== null && !(typeof foto === 'string' && /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(foto)))
    throw erro(400, 'Foto inválida.');
  db.prepare('UPDATE usuarios SET foto = ? WHERE id = ?').run(foto, usuario.id);
  return buscarUsuario(usuario.id);
});

/* --- Registros exibidos nas telas (usuário e administrador) --- */
const registros = (uid) => ({
  vacinas: db.prepare(`SELECT id, nome, dose, status, local AS local_unidade, data_prevista
    FROM vacinas WHERE usuario_id = ? ORDER BY data_prevista, id`).all(uid),
  medicamentos: db.prepare(`SELECT m.id, m.nome, m.dosagem, m.observacoes, l.horario
    FROM medicamentos m LEFT JOIN lembretes l ON l.medicamento_id = m.id
    WHERE m.usuario_id = ? ORDER BY l.horario, m.id`).all(uid),
  consultas: db.prepare(`SELECT id, medico AS profissional, especialidade, local AS local_nome, data_hora, status, observacoes
    FROM consultas WHERE usuario_id = ? ORDER BY data_hora, id`).all(uid),
  notificacoes: db.prepare('SELECT id, modulo, mensagem FROM avisos WHERE usuario_id = ? ORDER BY id').all(uid)
});

rota('GET', '/api/meus-dados', ({ usuario }) => registros(usuario.id));

/* --- Administrador --- */
function exigirAdmin(usuario) {
  if (!db.prepare('SELECT 1 FROM usuarios WHERE id = ? AND is_admin = 1').get(usuario.id))
    throw erro(403, 'Acesso restrito ao administrador.');
}
function usuarioComum(id) {
  if (!db.prepare('SELECT 1 FROM usuarios WHERE id = ? AND is_admin = 0').get(id))
    throw erro(404, 'Usuário não encontrado.');
}
function campo(body, nome, { obrigatorio = true, max = 200 } = {}) {
  const v = txt(body[nome], max);
  if (obrigatorio && !v) throw erro(400, `Preencha o campo "${nome}".`);
  return v;
}
function opcao(body, nome, lista) {
  if (!lista.includes(body[nome])) throw erro(400, `Valor inválido em "${nome}".`);
  return body[nome];
}

rota('GET', '/api/admin/usuarios', ({ usuario }) => {
  exigirAdmin(usuario);
  return db.prepare('SELECT id, nome, usuario FROM usuarios WHERE is_admin = 0 ORDER BY nome').all();
});

rota('GET', '/api/admin/usuarios/:uid/registros', ({ params, usuario }) => {
  exigirAdmin(usuario);
  usuarioComum(params.uid);
  return registros(params.uid);
});

rota('POST', '/api/admin/usuarios/:uid/:tipo', ({ params, body, usuario, res }) => {
  exigirAdmin(usuario);
  usuarioComum(params.uid);
  const uid = Number(params.uid);

  if (params.tipo === 'vacinas') {
    const data = campo(body, 'data_prevista');
    if (!dataValida(data)) throw erro(400, 'Data inválida.');
    db.prepare('INSERT INTO vacinas (usuario_id, nome, dose, status, data_prevista, local) VALUES (?, ?, ?, ?, ?, ?)')
      .run(uid, campo(body, 'nome'), campo(body, 'dose'),
        opcao(body, 'status', ['pendente', 'agendada', 'aplicada', 'vencida']), data,
        campo(body, 'local_unidade', { obrigatorio: false }));
  } else if (params.tipo === 'medicamentos') {
    const horario = campo(body, 'horario');
    if (!horaValida(horario)) throw erro(400, 'Horário inválido.');
    const nome = campo(body, 'nome');
    const dosagem = campo(body, 'dosagem');
    const obs = campo(body, 'observacoes', { obrigatorio: false });
    transacao(() => {
      const r = db.prepare('INSERT INTO medicamentos (usuario_id, nome, dosagem, observacoes) VALUES (?, ?, ?, ?)')
        .run(uid, nome, dosagem, obs);
      db.prepare('INSERT INTO lembretes (medicamento_id, horario) VALUES (?, ?)').run(r.lastInsertRowid, horario);
    });
  } else if (params.tipo === 'consultas') {
    const dataHora = campo(body, 'data_hora').replace('T', ' ');
    if (!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(dataHora) || !dataValida(dataHora.slice(0, 10)) || !horaValida(dataHora.slice(11)))
      throw erro(400, 'Data/hora inválida.');
    db.prepare(`INSERT INTO consultas (usuario_id, medico, especialidade, local, data_hora, status, observacoes)
      VALUES (?, ?, ?, ?, ?, ?, ?)`)
      .run(uid, campo(body, 'profissional'), campo(body, 'especialidade'), campo(body, 'local_nome'), dataHora,
        opcao(body, 'status', ['agendada', 'realizada', 'cancelada', 'vencida']),
        campo(body, 'observacoes', { obrigatorio: false }));
  } else if (params.tipo === 'notificacoes') {
    db.prepare('INSERT INTO avisos (usuario_id, modulo, mensagem) VALUES (?, ?, ?)')
      .run(uid, opcao(body, 'modulo', PAGINAS), campo(body, 'mensagem', { max: 1000 }));
  } else {
    throw erro(404, 'Tipo desconhecido.');
  }
  res.statusCode = 201;
  return { ok: true };
});

// nomes de tabela fixos: nunca vêm direto do navegador
const TABELAS = new Map([['vacinas', 'vacinas'], ['medicamentos', 'medicamentos'], ['consultas', 'consultas'], ['notificacoes', 'avisos']]);

rota('DELETE', '/api/admin/usuarios/:uid/:tipo/:rid', ({ params, usuario }) => {
  exigirAdmin(usuario);
  const tabela = TABELAS.get(params.tipo);
  if (!tabela) throw erro(404, 'Tipo desconhecido.');
  const r = db.prepare(`DELETE FROM ${tabela} WHERE id = ? AND usuario_id = ?`).run(params.rid, params.uid);
  if (!r.changes) throw erro(404, 'Registro não encontrado.');
  return { ok: true };
});

/* --- Vacinas --- */
rota('GET', '/api/vacinas', ({ usuario }) => {
  const linhas = db
    .prepare('SELECT id, nome, local, status, data_prevista FROM vacinas WHERE usuario_id = ? ORDER BY data_prevista IS NULL, data_prevista, nome')
    .all(usuario.id);
  return {
    vencidas: linhas.filter((v) => v.status === 'vencida'),
    pendentes: linhas.filter((v) => v.status === 'pendente'),
    agendadas: linhas.filter((v) => v.status === 'agendada')
  };
});

rota('POST', '/api/vacinas', ({ body, usuario, res }) => {
  const nome = txt(body.nome, 120);
  const local = txt(body.local, 160);
  const status = txt(body.status, 20);
  const data = txt(body.data_prevista, 10) || null;
  if (!nome) throw erro(400, 'Informe o nome da vacina.');
  if (!['vencida', 'pendente', 'agendada'].includes(status)) throw erro(400, 'Status inválido (vencida, pendente ou agendada).');
  if (data && !dataValida(data)) throw erro(400, 'Data inválida (use AAAA-MM-DD).');
  const r = db.prepare('INSERT INTO vacinas (usuario_id, nome, local, status, data_prevista) VALUES (?, ?, ?, ?, ?)')
    .run(usuario.id, nome, local, status, data);
  res.statusCode = 201;
  return { id: Number(r.lastInsertRowid) };
});

rota('DELETE', '/api/vacinas/:id', ({ params, usuario }) => {
  const r = db.prepare('DELETE FROM vacinas WHERE id = ? AND usuario_id = ?').run(params.id, usuario.id);
  if (!r.changes) throw erro(404, 'Vacina não encontrada.');
  return { ok: true };
});

/* --- Consultas --- */
rota('GET', '/api/consultas', ({ usuario }) => {
  const a = agora();
  const agoraTxt = `${a.data} ${a.hora}`;
  const linhas = db
    .prepare("SELECT id, medico, local, data_hora FROM consultas WHERE usuario_id = ? AND status = 'agendada' ORDER BY data_hora")
    .all(usuario.id);
  return {
    vencidas: linhas.filter((c) => c.data_hora < agoraTxt),
    agendadas: linhas.filter((c) => c.data_hora >= agoraTxt)
  };
});

rota('POST', '/api/consultas', ({ body, usuario, res }) => {
  const medico = txt(body.medico, 120);
  const local = txt(body.local, 160);
  const dataHora = txt(body.data_hora, 16).replace('T', ' ');
  if (!medico) throw erro(400, 'Informe o médico.');
  if (!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(dataHora) || !dataValida(dataHora.slice(0, 10)) || !horaValida(dataHora.slice(11)))
    throw erro(400, 'Data/hora inválida (use AAAA-MM-DD HH:MM).');
  const r = db.prepare('INSERT INTO consultas (usuario_id, medico, local, data_hora) VALUES (?, ?, ?, ?)')
    .run(usuario.id, medico, local, dataHora);
  res.statusCode = 201;
  return { id: Number(r.lastInsertRowid) };
});

rota('DELETE', '/api/consultas/:id', ({ params, usuario }) => {
  const r = db.prepare('DELETE FROM consultas WHERE id = ? AND usuario_id = ?').run(params.id, usuario.id);
  if (!r.changes) throw erro(404, 'Consulta não encontrada.');
  return { ok: true };
});

/* --- Medicamentos / lembretes do dia --- */
rota('GET', '/api/remedios', ({ usuario }) => {
  const a = agora();
  const lembretes = db.prepare(`
    SELECT l.id, m.id AS medicamento_id, m.nome, m.finalidade, l.horario,
           EXISTS (SELECT 1 FROM tomadas t WHERE t.lembrete_id = l.id AND t.data = ?) AS tomado
      FROM lembretes l JOIN medicamentos m ON m.id = l.medicamento_id
     WHERE m.usuario_id = ?
     ORDER BY l.horario, m.nome
  `).all(a.data, usuario.id).map((l) => ({ ...l, tomado: !!l.tomado }));
  return { data: a.data, hora: a.hora, lembretes };
});

rota('POST', '/api/medicamentos', ({ body, usuario, res }) => {
  const nome = txt(body.nome, 120);
  const finalidade = txt(body.finalidade, 120);
  const horarios = Array.isArray(body.horarios) ? [...new Set(body.horarios.map((h) => txt(h, 5)))] : [];
  if (!nome) throw erro(400, 'Informe o nome do medicamento.');
  if (!horarios.length || !horarios.every(horaValida)) throw erro(400, 'Informe ao menos um horário válido (HH:MM).');
  const id = transacao(() => {
    const mid = Number(db.prepare('INSERT INTO medicamentos (usuario_id, nome, finalidade) VALUES (?, ?, ?)')
      .run(usuario.id, nome, finalidade).lastInsertRowid);
    const ins = db.prepare('INSERT INTO lembretes (medicamento_id, horario) VALUES (?, ?)');
    horarios.forEach((h) => ins.run(mid, h));
    return mid;
  });
  res.statusCode = 201;
  return { id };
});

rota('DELETE', '/api/medicamentos/:id', ({ params, usuario }) => {
  const r = db.prepare('DELETE FROM medicamentos WHERE id = ? AND usuario_id = ?').run(params.id, usuario.id);
  if (!r.changes) throw erro(404, 'Medicamento não encontrado.');
  return { ok: true };
});

// Marca (ou desmarca) uma dose de hoje como tomada
rota('POST', '/api/remedios/tomadas', ({ body, usuario }) => {
  const id = Number(body.lembrete_id);
  const dono = db.prepare(`
    SELECT 1 FROM lembretes l JOIN medicamentos m ON m.id = l.medicamento_id
     WHERE l.id = ? AND m.usuario_id = ?
  `).get(id, usuario.id);
  if (!dono) throw erro(404, 'Lembrete não encontrado.');
  const hoje = agora().data;
  if (body.tomado === false) db.prepare('DELETE FROM tomadas WHERE lembrete_id = ? AND data = ?').run(id, hoje);
  else db.prepare('INSERT OR IGNORE INTO tomadas (lembrete_id, data) VALUES (?, ?)').run(id, hoje);
  return { ok: true };
});

/* --- Notificações (sino de cada página) --- */
rota('GET', '/api/notificacoes', ({ usuario }) => {
  const linhas = db.prepare('SELECT pagina, ativa FROM preferencias_notificacao WHERE usuario_id = ?').all(usuario.id);
  const saida = Object.fromEntries(PAGINAS.map((p) => [p, false]));
  linhas.forEach((l) => { saida[l.pagina] = !!l.ativa; });
  return saida;
});

rota('PUT', '/api/notificacoes/:pagina', ({ params, body, usuario }) => {
  if (!PAGINAS.includes(params.pagina)) throw erro(404, 'Página inválida.');
  if (typeof body.ativa !== 'boolean') throw erro(400, 'Informe "ativa" como true ou false.');
  db.prepare(`
    INSERT INTO preferencias_notificacao (usuario_id, pagina, ativa) VALUES (?, ?, ?)
    ON CONFLICT (usuario_id, pagina) DO UPDATE SET ativa = excluded.ativa
  `).run(usuario.id, params.pagina, body.ativa ? 1 : 0);
  return { pagina: params.pagina, ativa: body.ativa };
});

/* ---------- Infra HTTP ---------- */
function lerCookies(req) {
  const saida = {};
  for (const parte of (req.headers.cookie || '').split(';')) {
    const i = parte.indexOf('=');
    if (i > 0) saida[parte.slice(0, i).trim()] = parte.slice(i + 1).trim();
  }
  return saida;
}

async function lerCorpo(req) {
  const pedacos = [];
  let total = 0;
  for await (const p of req) {
    total += p.length;
    if (total > 300_000) throw erro(413, 'Corpo da requisição muito grande.');
    pedacos.push(p);
  }
  if (!pedacos.length) return {};
  if (!String(req.headers['content-type'] || '').includes('application/json'))
    throw erro(415, 'Use Content-Type: application/json.');
  try {
    const dados = JSON.parse(Buffer.concat(pedacos).toString('utf8'));
    return dados && typeof dados === 'object' ? dados : {};
  } catch {
    throw erro(400, 'JSON inválido.');
  }
}

function sessaoDe(req) {
  const token = lerCookies(req).sid;
  if (!token) return null;
  const tokenHash = hashToken(token);
  const s = db.prepare("SELECT usuario_id FROM sessoes WHERE token_hash = ? AND expira_em > datetime('now')").get(tokenHash);
  return s ? { usuario: { id: s.usuario_id }, tokenHash } : null;
}

function json(res, status, dados) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(dados));
}

async function tratarApi(req, res, pathname) {
  const ip = req.socket.remoteAddress || '';
  try {
    const candidatas = rotas.filter((r) => r.re.test(pathname));
    if (!candidatas.length) throw erro(404, 'Rota não encontrada.');
    const r = candidatas.find((c) => c.metodo === req.method);
    if (!r) throw erro(405, 'Método não permitido.');

    const sessao = sessaoDe(req);
    if (r.auth && !sessao) throw erro(401, 'Faça login para continuar.');

    const body = req.method === 'GET' ? {} : await lerCorpo(req);
    const params = r.re.exec(pathname).groups || {};
    const resultado = r.handler({
      req, res, ip, body, params,
      usuario: sessao?.usuario,
      tokenHash: sessao?.tokenHash
    });
    json(res, res.statusCode && res.statusCode !== 200 ? res.statusCode : 200, resultado);
  } catch (e) {
    if (e instanceof HttpError) return json(res, e.status, { erro: e.message });
    console.error(e);
    json(res, 500, { erro: 'Erro interno do servidor.' });
  }
}

const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp',
  '.svg': 'image/svg+xml', '.ico': 'image/x-icon'
};

function servirArquivo(req, res, pathname) {
  let rel;
  try { rel = decodeURIComponent(pathname); } catch { rel = '/'; }
  if (rel === '/') rel = '/index.html';
  const arquivo = path.normalize(path.join(PUBLIC, rel));
  // impede sair da pasta public (../)
  if (arquivo !== PUBLIC && !arquivo.startsWith(PUBLIC + path.sep)) { res.statusCode = 403; return res.end('Proibido'); }
  fs.stat(arquivo, (err, st) => {
    if (err || !st.isFile()) { res.statusCode = 404; return res.end('Não encontrado'); }
    res.setHeader('Content-Type', MIME[path.extname(arquivo).toLowerCase()] || 'application/octet-stream');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    fs.createReadStream(arquivo).pipe(res);
  });
}

export function criarServidor() {
  return http.createServer((req, res) => {
    const { pathname } = new URL(req.url, 'http://localhost');
    if (pathname.startsWith('/api/')) return tratarApi(req, res, pathname);
    if (req.method !== 'GET' && req.method !== 'HEAD') { res.statusCode = 405; return res.end(); }
    servirArquivo(req, res, pathname);
  });
}

// Execução direta: node src/server.js
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (!db.prepare('SELECT 1 FROM usuarios LIMIT 1').get()) semear();
  garantirAdmin();
  const porta = Number(process.env.PORT) || 3000;
  criarServidor().listen(porta, () => console.log(`MedControl rodando em http://localhost:${porta}`));
}
