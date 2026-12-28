const crypto = require("node:crypto");
const express = require("express");
const path = require("node:path");
const bcrypt = require("bcryptjs");
const multer = require("multer");
const { Pool } = require("pg");
const app = express();
const PORT = process.env.PORT || 3000;
const BASE_URL = (process.env.BASE_URL || `http://localhost:${PORT}`).replace(/\/$/, "");
const DATABASE_URL = process.env.DATABASE_URL || "";
const SESSION_SECRET = process.env.SESSION_SECRET || "troque-esta-frase-no-render";
const DONA_EMAIL = (process.env.DONA_EMAIL || "wxgames.oficial@gmail.com").toLowerCase();
const SAQUE_MINIMO_CENTAVOS = parseInt(process.env.SAQUE_MINIMO_CENTAVOS || "2000", 10);
const VALOR_PLAY_CENTAVOS = 0.5;
const SEGUNDOS_MINIMOS_PLAY = 30;
const MAX_ARQUIVO_BYTES = 45 * 1024 * 1024;
let pool = null;
if (DATABASE_URL) {
  pool = new Pool({ connectionString: DATABASE_URL, ssl: { rejectUnauthorized: false }, max: 5 });
  pool.on("error", (erro) => console.error("Erro no banco (conexão perdida):", erro.message));
}
function bancoOuErro(res) {
  if (!pool) { res.status(503).json({ erro: "Banco de dados não configurado. Coloque DATABASE_URL nas variáveis do Render." }); return null; }
  return pool;
}
function assinar(texto) { return crypto.createHmac("sha256", SESSION_SECRET).update(texto).digest("hex"); }
function criarCookieSessao(estudioId) {
  const expira = Date.now() + 90 * 24 * 60 * 60 * 1000;
  const dados = `${estudioId}.${expira}`;
  return `${dados}.${assinar(dados)}`;
}
function lerSessao(req) {
  const bolo = req.headers.cookie || "";
  const par = bolo.split(";").map((p) => p.trim()).find((p) => p.startsWith("wxstore_sessao="));
  if (!par) return null;
  const valor = decodeURIComponent(par.slice("wxstore_sessao=".length));
  const partes = valor.split(".");
  if (partes.length !== 3) return null;
  const [estudioId, expira, assinatura] = partes;
  if (assinar(`${estudioId}.${expira}`) !== assinatura) return null;
  if (Date.now() > Number(expira)) return null;
  return { estudioId: Number(estudioId) };
}
function cookieSessao(valor, maxAgeSegundos) {
  const seguro = BASE_URL.startsWith("https://") ? "; Secure" : "";
  return `wxstore_sessao=${encodeURIComponent(valor)}; HttpOnly; Path=/; Max-Age=${maxAgeSegundos}; SameSite=Lax${seguro}`;
}
async function estudioDaSessao(req) {
  const sessao = lerSessao(req);
  if (!sessao || !pool) return null;
  const r = await pool.query("SELECT id, nome, email, telefone, criado_em FROM estudios WHERE id = $1", [sessao.estudioId]);
  return r.rows[0] || null;
}
function exigirLogin(req, res, next) {
  estudioDaSessao(req).then((estudio) => {
    if (!estudio) return res.status(401).json({ erro: "Você precisa entrar no seu estúdio primeiro." });
    req.estudio = estudio; next();
  }).catch(() => res.status(500).json({ erro: "Erro ao conferir quem está logado." }));
}
function exigirDona(req, res, next) {
  if (!req.estudio || req.estudio.email.toLowerCase() !== DONA_EMAIL) return res.status(403).json({ erro: "Só a dona da loja pode ver isso." });
  next();
}
const playsPorIp = new Map();
function muitosPlaysDoMesmoIp(ip) {
  const agora = Date.now();
  const lista = (playsPorIp.get(ip) || []).filter((t) => agora - t < 60 * 60 * 1000);
  lista.push(agora); playsPorIp.set(ip, lista);
  return lista.length > 20;
}
function hashIp(req) {
  const ip = (req.headers["x-forwarded-for"] || req.socket.remoteAddress || "").toString().split(",")[0].trim();
  return crypto.createHash("sha256").update(ip).digest("hex").slice(0, 32);
}
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_ARQUIVO_BYTES },
  fileFilter: (req, arquivo, cb) => {
    const nome = (arquivo.originalname || "").toLowerCase();
    if (nome.endsWith(".html") || nome.endsWith(".zip")) return cb(null, true);
    cb(new Error("Só vale arquivo .html ou .zip."));
  },
});
app.use(express.json({ limit: "1mb" }));
app.use(express.urlencoded({ extended: true }));
app.use(express.static(path.join(__dirname, "public")));
app.get("/saude", async (req, res) => {
  let banco = "nao_configurado";
  if (pool) { try { await pool.query("SELECT 1"); banco = "ok"; } catch { banco = "erro"; } }
  res.json({ ok: true, servico: "wx-store", banco, hora: new Date().toISOString() });
});
app.get("/", (req, res) => res.sendFile(path.join(__dirname, "public", "index.html")));
app.get("/jogo", (req, res) => res.sendFile(path.join(__dirname, "public", "index.html")));
app.get("/auth/google", (req, res) => {
  res.send(`<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Entrar com o Google — WX STORE</title><style>body{font-family:system-ui,sans-serif;max-width:640px;margin:32px auto;padding:0 16px;line-height:1.6}a{display:inline-block;background:#111;color:#fff;padding:12px 18px;border-radius:10px;text-decoration:none}</style></head><body><h1>Entrar com o Google ainda não está ligado</h1><p>O botão "Continuar com o Google" ainda não funciona: ele precisaria de uma conta do Google Cloud e de uma chave, que ainda não foram criadas.</p><p>Por enquanto, a entrada no estúdio é por <strong>e-mail + senha</strong>. Volte para a loja e use "Entrar no estúdio".</p><p><a href="/">Voltar para a loja</a></p></body></html>`);
});
app.get("/api/jogos", async (req, res) => {
  const db = bancoOuErro(res); if (!db) return;
  try {
    const { categoria, busca } = req.query;
    const condicoes = ["j.status = 'no_ar'"]; const valores = [];
    if (categoria) { valores.push(categoria); condicoes.push(`j.categoria = $${valores.length}`); }
    if (busca) { valores.push(`%${busca}%`); condicoes.push(`j.nome ILIKE $${valores.length}`); }
    const r = await db.query(`SELECT j.id, j.nome, j.descricao, j.categoria, j.icone_url, j.banner_url, j.criado_em, e.nome AS estudio, (SELECT COUNT(*) FROM curtidas c WHERE c.jogo_id = j.id) AS curtidas, (SELECT COUNT(*) FROM plays p WHERE p.jogo_id = j.id AND p.valido) AS plays FROM jogos j JOIN estudios e ON e.id = j.estudio_id WHERE ${condicoes.join(" AND ")} ORDER BY j.criado_em DESC`, valores);
    res.json({ jogos: r.rows });
  } catch (erro) { res.status(500).json({ erro: "Não deu para listar os jogos." }); }
});
app.get("/api/jogos/:id", async (req, res) => {
  const db = bancoOuErro(res); if (!db) return;
  try {
    const r = await db.query(`SELECT j.id, j.estudio_id, j.nome, j.descricao, j.categoria, j.icone_url, j.banner_url, j.status, j.criado_em, e.nome AS estudio, (SELECT COUNT(*) FROM curtidas c WHERE c.jogo_id = j.id) AS curtidas, (SELECT COUNT(*) FROM plays p WHERE p.jogo_id = j.id AND p.valido) AS plays, (SELECT numero FROM versoes_jogo v WHERE v.jogo_id = j.id ORDER BY numero DESC LIMIT 1) AS versao_atual FROM jogos j JOIN estudios e ON e.id = j.estudio_id WHERE j.id = $1`, [req.params.id]);
    if (!r.rows[0]) return res.status(404).json({ erro: "Jogo não encontrado." });
    if (r.rows[0].status !== "no_ar") {
      const estudio = await estudioDaSessao(req).catch(() => null);
      const podeVer = estudio && (estudio.id === r.rows[0].estudio_id || estudio.email.toLowerCase() === DONA_EMAIL);
      if (!podeVer) return res.status(404).json({ erro: "Jogo não encontrado." });
    }
    res.json({ jogo: r.rows[0] });
  } catch (erro) { res.status(500).json({ erro: "Não deu para abrir o jogo." }); }
});
app.get("/api/jogos/:id/jogar", async (req, res) => {
  const db = bancoOuErro(res); if (!db) return;
  try {
    const r = await db.query(`SELECT v.tipo_arquivo, v.nome_arquivo, v.conteudo_html, v.arquivo_zip FROM versoes_jogo v JOIN jogos j ON j.id = v.jogo_id WHERE v.jogo_id = $1 AND j.status = 'no_ar' ORDER BY v.numero DESC LIMIT 1`, [req.params.id]);
    if (!r.rows[0]) return res.status(404).send("Jogo não encontrado ou fora do ar.");
    const v = r.rows[0];
    if (v.tipo_arquivo === "html") { res.setHeader("Content-Type", "text/html; charset=utf-8"); return res.send(v.conteudo_html || ""); }
    res.setHeader("Content-Type", "application/zip");
    res.setHeader("Content-Disposition", `attachment; filename="${v.nome_arquivo}"`);
    return res.send(v.arquivo_zip);
  } catch (erro) { res.status(500).send("Não deu para abrir o jogo."); }
});
app.post("/api/jogos/:id/curtir", async (req, res) => {
  const db = bancoOuErro(res); if (!db) return;
  const aparelho = String(req.body.aparelho || "").trim().slice(0, 128);
  if (!aparelho) return res.status(400).json({ erro: "Falta o código do aparelho." });
  try {
    const existe = await db.query("SELECT id FROM curtidas WHERE jogo_id = $1 AND aparelho = $2", [req.params.id, aparelho]);
    if (existe.rows[0]) { await db.query("DELETE FROM curtidas WHERE id = $1", [existe.rows[0].id]); return res.json({ curtido: false }); }
    await db.query("INSERT INTO curtidas (jogo_id, aparelho) VALUES ($1, $2)", [req.params.id, aparelho]);
    res.json({ curtido: true });
  } catch (erro) { res.status(500).json({ erro: "Não deu para curtir agora." }); }
});
app.post("/api/jogos/:id/play", async (req, res) => {
  const db = bancoOuErro(res); if (!db) return;
  const aparelho = String(req.body.aparelho || "").trim().slice(0, 128);
  const segundos = Math.max(0, parseInt(req.body.segundos || "0", 10) || 0);
  if (!aparelho) return res.status(400).json({ erro: "Falta o código do aparelho." });
  if (muitosPlaysDoMesmoIp(req.ip)) return res.status(429).json({ erro: "Muitos plays seguidos. Espere um pouco." });
  const ipHash = hashIp(req);
  try {
    const jogo = await db.query("SELECT id, estudio_id FROM jogos WHERE id = $1 AND status = 'no_ar'", [req.params.id]);
    if (!jogo.rows[0]) return res.status(404).json({ erro: "Jogo não encontrado ou fora do ar." });
    const valido = segundos >= SEGUNDOS_MINIMOS_PLAY;
    const r = await db.query(`INSERT INTO plays (jogo_id, aparelho, segundos, valido, ip_hash) VALUES ($1, $2, $3, $4, $5) ON CONFLICT (jogo_id, aparelho, dia) DO NOTHING RETURNING id`, [req.params.id, aparelho, segundos, valido, ipHash]);
    if (!r.rows[0]) return res.json({ contou: false, motivo: "Esse aparelho já contou um play neste jogo hoje." });
    if (!valido) return res.json({ contou: false, motivo: `Só conta depois de ${SEGUNDOS_MINIMOS_PLAY} segundos de jogo.` });
    await db.query(`INSERT INTO comissao (estudio_id, jogo_id, play_id, valor_centavos, data_liberacao) VALUES ($1, $2, $3, $4, CURRENT_DATE + INTERVAL '7 days')`, [jogo.rows[0].estudio_id, req.params.id, r.rows[0].id, VALOR_PLAY_CENTAVOS]);
    res.json({ contou: true });
  } catch (erro) { res.status(500).json({ erro: "Não deu para registrar o play." }); }
});
app.post("/api/estudios", async (req, res) => {
  const db = bancoOuErro(res); if (!db) return;
  const nome = String(req.body.nome || "").trim().slice(0, 100);
  const email = String(req.body.email || "").trim().toLowerCase().slice(0, 200);
  const senha = String(req.body.senha || "");
  const telefone = String(req.body.telefone || "").trim().slice(0, 30);
  if (!nome || !email.includes("@") || senha.length < 6) return res.status(400).json({ erro: "Preencha nome, um e-mail válido e uma senha com 6 letras ou mais." });
  try {
    const senhaHash = await bcrypt.hash(senha, 10);
    const r = await db.query("INSERT INTO estudios (nome, email, senha_hash, telefone) VALUES ($1, $2, $3, $4) RETURNING id, nome, email", [nome, email, senhaHash, telefone || null]);
    res.setHeader("Set-Cookie", cookieSessao(criarCookieSessao(r.rows[0].id), 90 * 24 * 60 * 60));
    res.status(201).json({ estudio: r.rows[0] });
  } catch (erro) {
    if (erro.code === "23505") return res.status(409).json({ erro: "Esse e-mail já tem um estúdio. Entre com a senha." });
    res.status(500).json({ erro: "Não deu para criar o estúdio." });
  }
});
app.post("/api/estudios/entrar", async (req, res) => {
  const db = bancoOuErro(res); if (!db) return;
  const email = String(req.body.email || "").trim().toLowerCase();
  const senha = String(req.body.senha || "");
  try {
    const r = await db.query("SELECT * FROM estudios WHERE email = $1", [email]);
    const estudio = r.rows[0];
    if (!estudio || !(await bcrypt.compare(senha, estudio.senha_hash))) return res.status(401).json({ erro: "E-mail ou senha errados." });
    await db.query("UPDATE estudios SET ultimo_acesso = now() WHERE id = $1", [estudio.id]);
    res.setHeader("Set-Cookie", cookieSessao(criarCookieSessao(estudio.id), 90 * 24 * 60 * 60));
    res.json({ estudio: { id: estudio.id, nome: estudio.nome, email: estudio.email } });
  } catch (erro) { res.status(500).json({ erro: "Não deu para entrar agora." }); }
});
app.post("/api/estudios/sair", (req, res) => { res.setHeader("Set-Cookie", cookieSessao("", 0)); res.json({ ok: true }); });
app.get("/api/estudios/eu", exigirLogin, (req, res) => res.json({ estudio: req.estudio }));
app.get("/api/estudios/eu/jogos", exigirLogin, async (req, res) => {
  const db = bancoOuErro(res); if (!db) return;
  try {
    const r = await db.query(`SELECT j.*, (SELECT COUNT(*) FROM plays p WHERE p.jogo_id = j.id AND p.valido) AS plays, (SELECT COUNT(*) FROM curtidas c WHERE c.jogo_id = j.id) AS curtidas FROM jogos j WHERE j.estudio_id = $1 ORDER BY j.criado_em DESC`, [req.estudio.id]);
    res.json({ jogos: r.rows });
  } catch (erro) { res.status(500).json({ erro: "Não deu para listar seus jogos." }); }
});
app.get("/api/estudios/eu/comissao", exigirLogin, async (req, res) => {
  const db = bancoOuErro(res); if (!db) return;
  try {
    await db.query("UPDATE comissao SET status = 'disponivel' WHERE estudio_id = $1 AND status = 'amadurecendo' AND data_liberacao <= CURRENT_DATE", [req.estudio.id]);
    const r = await db.query(`SELECT status, COUNT(*) AS quantidade, COALESCE(SUM(valor_centavos), 0) AS centavos FROM comissao WHERE estudio_id = $1 GROUP BY status`, [req.estudio.id]);
    res.json({ resumo: r.rows, saque_minimo_centavos: SAQUE_MINIMO_CENTAVOS });
  } catch (erro) { res.status(500).json({ erro: "Não deu para ver sua comissão." }); }
});
app.post("/api/estudios/eu/saques", exigirLogin, async (req, res) => {
  const db = bancoOuErro(res); if (!db) return;
  const valor = parseInt(req.body.valor_centavos || "0", 10);
  const chavePix = String(req.body.chave_pix || "").trim().slice(0, 200);
  const tipoChave = String(req.body.tipo_chave_pix || "outra");
  if (!valor || valor < SAQUE_MINIMO_CENTAVOS) return res.status(400).json({ erro: `O saque mínimo é R$ ${(SAQUE_MINIMO_CENTAVOS / 100).toFixed(2).replace(".", ",")}.` });
  if (!chavePix) return res.status(400).json({ erro: "Digite sua chave Pix." });
  try {
    const saldo = await db.query("SELECT COALESCE(SUM(valor_centavos), 0) AS total FROM comissao WHERE estudio_id = $1 AND status = 'disponivel'", [req.estudio.id]);
    if (Number(saldo.rows[0].total) < valor) return res.status(400).json({ erro: "Seu saldo disponível é menor que esse valor." });
    await db.query("BEGIN");
    const disponiveis = await db.query(`SELECT id, valor_centavos FROM comissao WHERE estudio_id = $1 AND status = 'disponivel' ORDER BY criado_em ASC`, [req.estudio.id]);
    let soma = 0; const idsUsados = [];
    for (const linha of disponiveis.rows) { if (soma >= valor) break; idsUsados.push(linha.id); soma += Number(linha.valor_centavos); }
    if (idsUsados.length) await db.query("UPDATE comissao SET status = 'pago' WHERE id = ANY($1::int[])", [idsUsados]);
    const saque = await db.query(`INSERT INTO saques (estudio_id, valor_centavos, chave_pix, tipo_chave_pix) VALUES ($1, $2, $3, $4) RETURNING id, valor_centavos, status, criado_em`, [req.estudio.id, valor, chavePix, ["cpf", "cnpj", "email", "telefone", "aleatoria", "outra"].includes(tipoChave) ? tipoChave : "outra"]);
    await db.query("COMMIT");
    res.status(201).json({ saque: saque.rows[0], aviso: "Pedido enviado. A dona revisa e paga pelo Pix. Não é automático." });
  } catch (erro) { await db.query("ROLLBACK").catch(() => {}); res.status(500).json({ erro: "Não deu para pedir o saque." }); }
});
app.post("/api/jogos", exigirLogin, upload.single("arquivo"), async (req, res) => {
  const db = bancoOuErro(res); if (!db) return;
  try {
    const nome = String(req.body.nome || "").trim().slice(0, 120);
    const descricao = String(req.body.descricao || "").trim();
    const categoria = String(req.body.categoria || "Outros").trim().slice(0, 60);
    if (!nome) return res.status(400).json({ erro: "O jogo precisa de um nome." });
    if (!req.file) return res.status(400).json({ erro: "Envie o arquivo do jogo (.html ou .zip)." });
    const tipo = req.file.originalname.toLowerCase().endsWith(".zip") ? "zip" : "html";
    const jogoId = req.body.jogo_id ? Number(req.body.jogo_id) : null;
    await db.query("BEGIN");
    let id = jogoId;
    if (id) {
      const dono = await db.query("SELECT estudio_id FROM jogos WHERE id = $1", [id]);
      if (!dono.rows[0]) { await db.query("ROLLBACK"); return res.status(404).json({ erro: "Jogo não encontrado." }); }
      if (dono.rows[0].estudio_id !== req.estudio.id && req.estudio.email.toLowerCase() !== DONA_EMAIL) { await db.query("ROLLBACK"); return res.status(403).json({ erro: "Esse jogo não é do seu estúdio." }); }
      await db.query("UPDATE jogos SET nome = $1, descricao = $2, categoria = $3, atualizado_em = now() WHERE id = $4", [nome, descricao, categoria, id]);
    } else {
      const novo = await db.query("INSERT INTO jogos (estudio_id, nome, descricao, categoria) VALUES ($1, $2, $3, $4) RETURNING id", [req.estudio.id, nome, descricao, categoria]);
      id = novo.rows[0].id;
    }
    const v = await db.query("SELECT COALESCE(MAX(numero), 0) + 1 AS proximo FROM versoes_jogo WHERE jogo_id = $1", [id]);
    await db.query(`INSERT INTO versoes_jogo (jogo_id, numero, tipo_arquivo, nome_arquivo, tamanho_bytes, conteudo_html, arquivo_zip) VALUES ($1, $2, $3, $4, $5, $6, $7)`, [id, v.rows[0].proximo, tipo, req.file.originalname, req.file.size, tipo === "html" ? req.file.buffer.toString("utf-8") : null, tipo === "zip" ? req.file.buffer : null]);
    await db.query("COMMIT");
    res.status(201).json({ ok: true, jogo_id: id, versao: v.rows[0].proximo });
  } catch (erro) {
    await db.query("ROLLBACK").catch(() => {});
    if (erro.message && erro.message.includes("45")) return res.status(413).json({ erro: "O arquivo passa de 45 MB." });
    res.status(500).json({ erro: "Não deu para publicar o jogo." });
  }
});
app.use((erro, req, res, next) => {
  if (erro && erro.code === "LIMIT_FILE_SIZE") return res.status(413).json({ erro: "O arquivo passa de 45 MB." });
  if (erro && /Só vale arquivo/.test(erro.message)) return res.status(400).json({ erro: erro.message });
  next(erro);
});
app.get("/api/painel/estudios", exigirLogin, exigirDona, async (req, res) => {
  const db = bancoOuErro(res); if (!db) return;
  try {
    const r = await db.query(`SELECT e.id, e.nome, e.email, e.telefone, e.criado_em, (SELECT COUNT(*) FROM jogos j WHERE j.estudio_id = e.id) AS jogos FROM estudios e ORDER BY e.criado_em DESC`);
    res.json({ estudios: r.rows });
  } catch (erro) { res.status(500).json({ erro: "Não deu para listar os estúdios." }); }
});
app.get("/api/painel/saques", exigirLogin, exigirDona, async (req, res) => {
  const db = bancoOuErro(res); if (!db) return;
  try {
    const r = await db.query(`SELECT s.*, e.nome AS estudio, e.email FROM saques s JOIN estudios e ON e.id = s.estudio_id ORDER BY s.criado_em DESC`);
    res.json({ saques: r.rows });
  } catch (erro) { res.status(500).json({ erro: "Não deu para listar os saques." }); }
});
app.patch("/api/painel/saques/:id", exigirLogin, exigirDona, async (req, res) => {
  const db = bancoOuErro(res); if (!db) return;
  const status = String(req.body.status || "");
  if (!["aprovado", "pago", "recusado"].includes(status)) return res.status(400).json({ erro: "Status inválido." });
  try {
    await db.query("UPDATE saques SET status = $1, motivo_recusa = $2, resolvido_em = now() WHERE id = $3", [status, req.body.motivo_recusa || null, req.params.id]);
    res.json({ ok: true });
  } catch (erro) { res.status(500).json({ erro: "Não deu para atualizar o saque." }); }
});
app.patch("/api/painel/jogos/:id", exigirLogin, exigirDona, async (req, res) => {
  const db = bancoOuErro(res); if (!db) return;
  const status = String(req.body.status || "");
  if (!["no_ar", "fora_do_ar", "oculto"].includes(status)) return res.status(400).json({ erro: "Status inválido." });
  try {
    await db.query("UPDATE jogos SET status = $1, atualizado_em = now() WHERE id = $2", [status, req.params.id]);
    res.json({ ok: true });
  } catch (erro) { res.status(500).json({ erro: "Não deu para mudar o jogo." }); }
});
app.delete("/api/painel/jogos/:id", exigirLogin, exigirDona, async (req, res) => {
  const db = bancoOuErro(res); if (!db) return;
  try { await db.query("DELETE FROM jogos WHERE id = $1", [req.params.id]); res.json({ ok: true }); }
  catch (erro) { res.status(500).json({ erro: "Não deu para apagar o jogo." }); }
});
app.get("/api/doacoes", async (req, res) => {
  const db = bancoOuErro(res); if (!db) return;
  try {
    const r = await db.query("SELECT COALESCE(SUM(valor_centavos), 0) AS total_centavos, COUNT(*) AS quantidade FROM doacoes WHERE confirmado = TRUE");
    res.json({ total_centavos: Number(r.rows[0].total_centavos), quantidade: Number(r.rows[0].quantidade) });
  } catch (erro) { res.status(500).json({ erro: "Não deu para ver as doações." }); }
});
app.post("/api/doacoes", async (req, res) => {
  const db = bancoOuErro(res); if (!db) return;
  const valor = parseInt(req.body.valor_centavos || "0", 10);
  if (!valor || valor <= 0) return res.status(400).json({ erro: "Digite um valor maior que zero." });
  try {
    await db.query("INSERT INTO doacoes (valor_centavos, nome_doador, mensagem) VALUES ($1, $2, $3)", [valor, String(req.body.nome_doador || "").trim().slice(0, 100) || null, String(req.body.mensagem || "").trim().slice(0, 500) || null]);
    res.status(201).json({ ok: true, aviso: "Obrigada! A doação entra na conta quando a dona confirmar que o Pix chegou." });
  } catch (erro) { res.status(500).json({ erro: "Não deu para registrar a doação." }); }
});
app.listen(PORT, () => { console.log(`WX STORE no ar na porta ${PORT}. Banco configurado: ${Boolean(DATABASE_URL)}`); });
