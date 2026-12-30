// WX STORE — servidor da loja, fora do Muse.
// ============================================================
// O que ele faz:
//  1. Mostra a loja (a página em public/index.html).
//  2. Tem /saude para o Render saber que está vivo.
//  3. API da loja: listar jogos, ver um jogo, curtir, registrar play
//     (só vale depois de 30 segundos de jogo de verdade).
//  4. Estúdio: criar conta pelo formulário e entrar com o nome do
//     estúdio ou o e-mail + senha, publicar jogo (HTML ou .zip de até 45 MB),
//     ver sua comissão e pedir saque via Pix. O nome do estúdio e
//     a senha ficam guardados no servidor (a senha só como código
//     secreto, nunca escrita). No telefone, o login só fica guardado
//     se a pessoa aceitar os cookies; sem aceitar, precisa entrar
//     de novo toda vez. Sem aceitar os Termos de Uso, não dá para
//     criar estúdio, entrar nem publicar jogo.
//     REVISÃO: nenhum jogo publicado vai para a vitrine sozinho. Todo
//     jogo novo nasce "em_revisao" e só aparece na loja depois que a
//     dona aprovar. O estúdio vê o estado do jogo dele (em revisão,
//     aprovado ou recusado, com o motivo da recusa).
//  5. Painel da dona (só o e-mail wxgames.oficial@gmail.com): ver todos
//     os estúdios, aprovar ou recusar jogos em revisão (com motivo),
//     esconder ou apagar qualquer jogo, ver saques e doações.
//
// Segredos: ficam SÓ nas variáveis de ambiente (DATABASE_URL e
// SESSION_SECRET). Nunca neste arquivo, nunca no GitHub, nunca por
// mensagem. Senha de estúdio: só o hash (bcrypt), nunca a senha escrita.
//
// Não existe login com o Google: estúdio só se cria preenchendo
// o formulário, e a entrada é com o nome do estúdio ou o e-mail + senha.
// Não inventamos Client ID nem segredo do Google.
//
// Banco: Postgres no Neon (plano grátis). NÃO usar o Postgres grátis do
// Render: ele expira em 30 dias e apaga os dados.
// Plano grátis do Render: o servidor dorme após 15 minutos sem visita
// e acorda em cerca de 1 minuto na próxima visita. Isso é normal.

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
const SESSION_SECRET = process.env.SESSION_SECRET || "mude-este-segredo";
const DONA_EMAIL = (process.env.DONA_EMAIL || "wxgames.oficial@gmail.com").toLowerCase();
const SAQUE_MINIMO_CENTAVOS = parseInt(process.env.SAQUE_MINIMO_CENTAVOS || "2000", 10); // R$ 20,00
const VALOR_PLAY_CENTAVOS = 0.5; // R$ 0,005 por play válido = R$ 5,00 a cada 1.000 plays
const SEGUNDOS_MINIMOS_PLAY = 30;
const MAX_ARQUIVO_BYTES = 45 * 1024 * 1024; // 45 MB

// ------------------------------------------------------------
// Banco de dados (Neon). Se não houver DATABASE_URL, o servidor
// ainda liga e responde /saude, mas a API avisa que o banco
// não está configurado. Assim dá para testar sem o banco.
// ------------------------------------------------------------
let pool = null;
if (DATABASE_URL) {
  pool = new Pool({
    connectionString: DATABASE_URL,
    ssl: { rejectUnauthorized: false }, // o Neon exige conexão segura
    max: 5, // plano grátis: poucas conexões ao mesmo tempo
  });
  pool.on("error", (erro) => console.error("Erro no banco (conexão perdida):", erro.message));
}
function bancoOuErro(res) {
  if (!pool) {
    res.status(503).json({ erro: "Banco de dados não configurado. Coloque DATABASE_URL nas variáveis do Render." });
    return null;
  }
  return pool;
}

// ------------------------------------------------------------
// Sessão por cookie (mesmo padrão do servidor WXS).
// O cookie guarda: id do estúdio + validade + assinatura.
// A assinatura é feita com SESSION_SECRET, então ninguém consegue
// inventar um cookie de outro estúdio. Nada de sessão fica
// guardado no servidor: se o Render reiniciar, quem já entrou
// continua entrando (o cookie continua válido até vencer).
// ------------------------------------------------------------
function assinar(texto) {
  return crypto.createHmac("sha256", SESSION_SECRET).update(texto).digest("hex");
}
function criarCookieSessao(estudioId) {
  const expira = Date.now() + 90 * 24 * 60 * 60 * 1000; // 90 dias, como no GameForge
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
  if (assinar(`${estudioId}.${expira}`) !== assinatura) return null; // assinatura falsa
  if (Date.now() > Number(expira)) return null; // vencido
  return { estudioId: Number(estudioId) };
}
function cookieSessao(valor, maxAgeSegundos) {
  const seguro = BASE_URL.startsWith("https://") ? "; Secure" : "";
  return `wxstore_sessao=${encodeURIComponent(valor)}; HttpOnly; Path=/; Max-Age=${maxAgeSegundos}; SameSite=Lax${seguro}`;
}
// Cookie de login: SÓ fica guardado no telefone se a pessoa aceitou
// os cookies. Sem aceitar, o cookie é só da visita (sem prazo):
// quando fechar o navegador, o login some e precisa entrar de novo.
// A página também apaga o login ao abrir, quando os cookies estão recusados.
function cookieLogin(estudioId, aceitouCookies) {
  const valor = criarCookieSessao(estudioId);
  if (aceitouCookies) return cookieSessao(valor, 90 * 24 * 60 * 60); // 90 dias guardado
  const seguro = BASE_URL.startsWith("https://") ? "; Secure" : "";
  return `wxstore_sessao=${encodeURIComponent(valor)}; HttpOnly; Path=/; SameSite=Lax${seguro}`;
}
function aceitouCookiesNoPedido(req) {
  return req.body && (req.body.aceito_cookies === true || req.body.aceito_cookies === "true" || req.body.aceito_cookies === "on");
}
async function estudioDaSessao(req) {
  const sessao = lerSessao(req);
  if (!sessao || !pool) return null;
  const r = await pool.query("SELECT id, nome, email, telefone, sobre, tipo_jogo, site_rede_social, equipe_tamanho, idade, experiencia, marca_registrada, aceito_termos, criado_em FROM estudios WHERE id = $1", [sessao.estudioId]);
  return r.rows[0] || null;
}
function exigirLogin(req, res, next) {
  estudioDaSessao(req).then((estudio) => {
    if (!estudio) return res.status(401).json({ erro: "Você precisa entrar no seu estúdio primeiro." });
    req.estudio = estudio;
    next();
  }).catch(() => res.status(500).json({ erro: "Erro ao conferir quem está logado." }));
}
function exigirDona(req, res, next) {
  if (!req.estudio || req.estudio.email.toLowerCase() !== DONA_EMAIL) {
    return res.status(403).json({ erro: "Só a dona da loja pode ver isso." });
  }
  next();
}

// Anti-fraude simples, na memória: no máximo 20 plays por endereço
// de internet por hora. (O limite forte está no banco: 1 play por
// aparelho, por jogo, por dia.)
const playsPorIp = new Map(); // ip -> [horários]
function muitosPlaysDoMesmoIp(ip) {
  const agora = Date.now();
  const lista = (playsPorIp.get(ip) || []).filter((t) => agora - t < 60 * 60 * 1000);
  lista.push(agora);
  playsPorIp.set(ip, lista);
  return lista.length > 20;
}
function hashIp(req) {
  const ip = (req.headers["x-forwarded-for"] || req.socket.remoteAddress || "").toString().split(",")[0].trim();
  return crypto.createHash("sha256").update(ip).digest("hex").slice(0, 32);
}

// Upload do jogo: na memória, até 45 MB, só .html ou .zip.
// Ícone e banner: imagem até 2 MB (o limite de 2 MB é conferido na rota).
const MAX_IMAGEM_BYTES = 2 * 1024 * 1024; // 2 MB
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_ARQUIVO_BYTES },
  fileFilter: (req, arquivo, cb) => {
    const nome = (arquivo.originalname || "").toLowerCase();
    if (arquivo.fieldname === "icone" || arquivo.fieldname === "banner") {
      const okExt = nome.endsWith(".png") || nome.endsWith(".jpg") || nome.endsWith(".jpeg") || nome.endsWith(".gif") || nome.endsWith(".webp") || nome.endsWith(".svg");
      if ((arquivo.mimetype || "").startsWith("image/") && okExt) return cb(null, true);
      return cb(new Error("O ícone e o banner precisam ser imagem (PNG, JPG, GIF, WebP ou SVG)."));
    }
    if (nome.endsWith(".html") || nome.endsWith(".zip")) return cb(null, true);
    cb(new Error("Só vale arquivo .html ou .zip."));
  },
});
const uploadJogo = upload.fields([
  { name: "arquivo", maxCount: 1 },
  { name: "arquivo_gerenciador", maxCount: 1 },
  { name: "icone", maxCount: 1 },
  { name: "banner", maxCount: 1 },
]);

app.use(express.json({ limit: "1mb" }));
app.use(express.urlencoded({ extended: true }));
app.use(express.static(path.join(__dirname, "public")));

// ------------------------------------------------------------
// /saude — o Render chama para saber se o servidor está vivo.
// ------------------------------------------------------------
app.get("/saude", async (req, res) => {
  let banco = "nao_configurado";
  if (pool) {
    try { await pool.query("SELECT 1"); banco = "ok"; }
    catch { banco = "erro"; }
  }
  res.json({ ok: true, servico: "wx-store", banco, hora: new Date().toISOString() });
});

// ------------------------------------------------------------
// Loja (páginas)
// ------------------------------------------------------------
app.get("/", (req, res) => res.sendFile(path.join(__dirname, "public", "index.html")));
// Ver um jogo: /jogo?id=3  (o ?jogo=id também funciona)
app.get("/jogo", (req, res) => res.sendFile(path.join(__dirname, "public", "index.html")));
// Páginas separadas, cada uma com seu endereço direto:
// /termos, /privacidade, /contato, /sobre e /cookies.
// Todas abrem a mesma página da loja, que já abre direto na
// página certa (veja o ?pagina= / endereço no index.html).
app.get("/termos", (req, res) => res.sendFile(path.join(__dirname, "public", "index.html")));
app.get("/privacidade", (req, res) => res.sendFile(path.join(__dirname, "public", "index.html")));
app.get("/contato", (req, res) => res.sendFile(path.join(__dirname, "public", "index.html")));
app.get("/sobre", (req, res) => res.sendFile(path.join(__dirname, "public", "index.html")));
app.get("/cookies", (req, res) => res.sendFile(path.join(__dirname, "public", "index.html")));
// Painel do desenvolvedor: /console abre a loja direto no estúdio.
app.get("/console", (req, res) => res.sendFile(path.join(__dirname, "public", "index.html")));

// ------------------------------------------------------------
// API — JOGOS (público: qualquer visitante)
// ------------------------------------------------------------
// Listar jogos no ar. ?categoria= filtra. ?busca= procura no nome.
// REVISÃO: só aparece aqui jogo aprovado pela dona. Jogo em revisão
// ou recusado não aparece na vitrine para ninguém.
app.get("/api/jogos", async (req, res) => {
  const db = bancoOuErro(res); if (!db) return;
  try {
    const { categoria, busca } = req.query;
    const condicoes = ["j.status = 'no_ar'", "j.revisao_status = 'aprovado'"];
    const valores = [];
    if (categoria) { valores.push(categoria); condicoes.push(`j.categoria = $${valores.length}`); }
    if (busca) { valores.push(`%${busca}%`); condicoes.push(`j.nome ILIKE $${valores.length}`); }
    const r = await db.query(
      `SELECT j.id, j.nome, j.descricao, j.categoria, j.como_jogar, j.idade_recomendada, j.controle, j.icone_url, j.banner_url,
              j.criado_em, e.nome AS estudio,
              (SELECT COUNT(*) FROM curtidas c WHERE c.jogo_id = j.id) AS curtidas,
              (SELECT COUNT(*) FROM plays p WHERE p.jogo_id = j.id AND p.valido) AS plays
       FROM jogos j JOIN estudios e ON e.id = j.estudio_id
       WHERE ${condicoes.join(" AND ")} ORDER BY j.criado_em DESC`,
      valores);
    res.json({ jogos: r.rows });
  } catch (erro) { res.status(500).json({ erro: "Não deu para listar os jogos." }); }
});
// Ver um jogo (?jogo=id na página, ou /api/jogos/3 aqui).
app.get("/api/jogos/:id", async (req, res) => {
  const db = bancoOuErro(res); if (!db) return;
  try {
    const r = await db.query(
      `SELECT j.id, j.estudio_id, j.nome, j.descricao, j.categoria, j.como_jogar, j.idade_recomendada, j.controle, j.jogadores, j.tem_som, j.funciona_offline, j.versao_jogo, j.icone_url, j.banner_url,
              j.status, j.revisao_status, j.revisao_motivo, j.revisado_em, j.criado_em, e.nome AS estudio,
              (SELECT COUNT(*) FROM curtidas c WHERE c.jogo_id = j.id) AS curtidas,
              (SELECT COUNT(*) FROM plays p WHERE p.jogo_id = j.id AND p.valido) AS plays,
              (SELECT numero FROM versoes_jogo v WHERE v.jogo_id = j.id ORDER BY numero DESC LIMIT 1) AS versao_atual
       FROM jogos j JOIN estudios e ON e.id = j.estudio_id WHERE j.id = $1`,
      [req.params.id]);
    if (!r.rows[0]) return res.status(404).json({ erro: "Jogo não encontrado." });
    if (r.rows[0].status !== "no_ar" || r.rows[0].revisao_status !== "aprovado") {
      // Jogo fora do ar, oculto, em revisão ou recusado: só o próprio
      // estúdio ou a dona vê (o estúdio vê o motivo da recusa, se tiver).
      const estudio = await estudioDaSessao(req).catch(() => null);
      const podeVer = estudio && (estudio.id === r.rows[0].estudio_id || estudio.email.toLowerCase() === DONA_EMAIL);
      if (!podeVer) return res.status(404).json({ erro: "Jogo não encontrado." });
    }
    res.json({ jogo: r.rows[0] });
  } catch (erro) { res.status(500).json({ erro: "Não deu para abrir o jogo." }); }
});

// Jogar: devolve o arquivo da versão atual do jogo (HTML direto,
// ou o .zip para baixar). Só jogo no ar e aprovado.
// Exceção: o próprio estúdio e a dona também conseguem jogar um jogo
// em revisão, para testar antes de aprovar. Mais ninguém consegue.
app.get("/api/jogos/:id/jogar", async (req, res) => {
  const db = bancoOuErro(res); if (!db) return;
  try {
    const jogo = await db.query("SELECT estudio_id, status, revisao_status FROM jogos WHERE id = $1", [req.params.id]);
    if (!jogo.rows[0]) return res.status(404).send("Jogo não encontrado ou fora do ar.");
    const j = jogo.rows[0];
    const liberado = j.status === "no_ar" && j.revisao_status === "aprovado";
    if (!liberado) {
      const estudio = await estudioDaSessao(req).catch(() => null);
      const podeTestar = estudio && (estudio.id === j.estudio_id || estudio.email.toLowerCase() === DONA_EMAIL);
      if (!podeTestar) return res.status(404).send("Jogo não encontrado ou fora do ar.");
    }
    const r = await db.query(
      `SELECT v.tipo_arquivo, v.nome_arquivo, v.conteudo_html, v.arquivo_zip
       FROM versoes_jogo v WHERE v.jogo_id = $1 ORDER BY v.numero DESC LIMIT 1`,
      [req.params.id]);
    if (!r.rows[0]) return res.status(404).send("Jogo não encontrado ou fora do ar.");
    const v = r.rows[0];
    if (v.tipo_arquivo === "html") {
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      return res.send(v.conteudo_html || "");
    }
    res.setHeader("Content-Type", "application/zip");
    res.setHeader("Content-Disposition", `attachment; filename="${v.nome_arquivo}"`);
    return res.send(v.arquivo_zip);
  } catch (erro) { res.status(500).send("Não deu para abrir o jogo."); }
});

// Curtir (ou tirar a curtida). Precisa do código do aparelho.
app.post("/api/jogos/:id/curtir", async (req, res) => {
  const db = bancoOuErro(res); if (!db) return;
  const aparelho = String(req.body.aparelho || "").trim().slice(0, 128);
  if (!aparelho) return res.status(400).json({ erro: "Falta o código do aparelho." });
  try {
    const existe = await db.query("SELECT id FROM curtidas WHERE jogo_id = $1 AND aparelho = $2", [req.params.id, aparelho]);
    if (existe.rows[0]) {
      await db.query("DELETE FROM curtidas WHERE id = $1", [existe.rows[0].id]);
      return res.json({ curtido: false });
    }
    await db.query("INSERT INTO curtidas (jogo_id, aparelho) VALUES ($1, $2)", [req.params.id, aparelho]);
    res.json({ curtido: true });
  } catch (erro) { res.status(500).json({ erro: "Não deu para curtir agora." }); }
});

// Registrar play. SÓ VALE se segundos >= 30. O navegador do jogador
// tem que mandar os segundos jogados de verdade (a página da loja faz isso
// sozinha quando a pessoa joga). Anti-fraude: 1 play por aparelho, por
// jogo, por dia; no máximo 20 plays por endereço de internet por hora.
app.post("/api/jogos/:id/play", async (req, res) => {
  const db = bancoOuErro(res); if (!db) return;
  const aparelho = String(req.body.aparelho || "").trim().slice(0, 128);
  const segundos = Math.max(0, parseInt(req.body.segundos || "0", 10) || 0);
  if (!aparelho) return res.status(400).json({ erro: "Falta o código do aparelho." });
  if (muitosPlaysDoMesmoIp(req.ip)) return res.status(429).json({ erro: "Muitos plays seguidos. Espere um pouco." });
  const ipHash = hashIp(req);
  try {
    const jogo = await db.query("SELECT id, estudio_id FROM jogos WHERE id = $1 AND status = 'no_ar' AND revisao_status = 'aprovado'", [req.params.id]);
    if (!jogo.rows[0]) return res.status(404).json({ erro: "Jogo não encontrado ou fora do ar." });
    // Guarda o play. Se o mesmo aparelho já jogou esse jogo hoje,
    // o banco barra (UNIQUE) e a gente só avisa que já contou.
    const valido = segundos >= SEGUNDOS_MINIMOS_PLAY;
    const r = await db.query(
      `INSERT INTO plays (jogo_id, aparelho, segundos, valido, ip_hash)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (jogo_id, aparelho, dia) DO NOTHING RETURNING id`,
      [req.params.id, aparelho, segundos, valido, ipHash]);
    if (!r.rows[0]) return res.json({ contou: false, motivo: "Esse aparelho já contou um play neste jogo hoje." });
    if (!valido) return res.json({ contou: false, motivo: `Só conta depois de ${SEGUNDOS_MINIMOS_PLAY} segundos de jogo.` });
    // Play válido: cria o lançamento da comissão (amadurecendo 7 dias).
    await db.query(
      `INSERT INTO comissao (estudio_id, jogo_id, play_id, valor_centavos, data_liberacao)
       VALUES ($1, $2, $3, $4, CURRENT_DATE + INTERVAL '7 days')`,
      [jogo.rows[0].estudio_id, req.params.id, r.rows[0].id, VALOR_PLAY_CENTAVOS]);
    res.json({ contou: true });
  } catch (erro) { res.status(500).json({ erro: "Não deu para registrar o play." }); }
});

// ------------------------------------------------------------
// API — ESTÚDIO (criar conta, entrar, sair, ver quem sou)
// ------------------------------------------------------------
app.post("/api/estudios", async (req, res) => {
  const db = bancoOuErro(res); if (!db) return;
  const nome = String(req.body.nome || "").trim().slice(0, 100);
  const email = String(req.body.email || "").trim().toLowerCase().slice(0, 200);
  const senha = String(req.body.senha || "");
  const telefone = String(req.body.telefone || "").trim().slice(0, 30);
  const sobre = String(req.body.sobre || "").trim().slice(0, 500) || null;
  const tipoJogo = ["Ação", "Aventura", "Puzzle", "Corrida", "Cartas", "Outros"].includes(String(req.body.tipo_jogo || "")) ? String(req.body.tipo_jogo) : null;
  const siteRedeSocial = String(req.body.site_rede_social || "").trim().slice(0, 200) || null;
  const equipeTamanho = ["Só eu", "2 a 3 pessoas", "4 a 10 pessoas", "Mais de 10 pessoas"].includes(String(req.body.equipe_tamanho || "")) ? String(req.body.equipe_tamanho) : null;
  const idadeNum = parseInt(String(req.body.idade || ""), 10);
  const idade = Number.isInteger(idadeNum) && idadeNum >= 1 && idadeNum <= 120 ? idadeNum : null;
  const experiencia = String(req.body.experiencia || "").trim().slice(0, 500) || null;
  const marcaRegistrada = ["Sim", "Não", "Em processo"].includes(String(req.body.marca_registrada || "")) ? String(req.body.marca_registrada) : null;
  if (!nome || !email.includes("@") || senha.length < 6) {
    return res.status(400).json({ erro: "Preencha nome, um e-mail válido e uma senha com 6 letras ou mais." });
  }
  if (!equipeTamanho) {
    return res.status(400).json({ erro: "Diga quantas pessoas tem na equipe do estúdio." });
  }
  if (!idade) {
    return res.status(400).json({ erro: "Diga a sua idade." });
  }
  if (idade < 18) {
    return res.status(400).json({ erro: "Menor de 18 anos precisa de um responsável maior de 18 anos para criar o estúdio." });
  }
  if (!marcaRegistrada) {
    return res.status(400).json({ erro: "Diga se o estúdio tem marca registrada." });
  }
  // Sem aceitar os Termos de Uso, não dá para criar o estúdio.
  if (!(req.body.aceito_termos === true || req.body.aceito_termos === "true" || req.body.aceito_termos === "on")) {
    return res.status(400).json({ erro: "Para criar o estúdio, marque que você leu e aceitou os Termos de Uso e a Política de Privacidade." });
  }
  try {
    const senhaHash = await bcrypt.hash(senha, 10);
    const r = await db.query(
      "INSERT INTO estudios (nome, email, senha_hash, telefone, sobre, tipo_jogo, site_rede_social, equipe_tamanho, idade, experiencia, marca_registrada, aceito_termos) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, TRUE) RETURNING id, nome, email",
      [nome, email, senhaHash, telefone || null, sobre, tipoJogo, siteRedeSocial, equipeTamanho, idade, experiencia, marcaRegistrada]);
    res.setHeader("Set-Cookie", cookieLogin(r.rows[0].id, aceitouCookiesNoPedido(req)));
    res.status(201).json({ estudio: r.rows[0] });
  } catch (erro) {
    if (erro.code === "23505") return res.status(409).json({ erro: "Esse e-mail já tem um estúdio. Entre com a senha." });
    res.status(500).json({ erro: "Não deu para criar o estúdio." });
  }
});

app.post("/api/estudios/entrar", async (req, res) => {
  const db = bancoOuErro(res); if (!db) return;
  // Entrada é com o NOME DO ESTÚDIO ou o E-MAIL + senha, num campo só.
  // Se o valor tem @, é e-mail; se não tem, é nome. O e-mail continua
  // valendo como alternativa (para quem já tem estúdio e lembra do e-mail).
  let nome = String(req.body.nome || "").trim();
  let email = String(req.body.email || "").trim().toLowerCase();
  if (nome.includes("@") && !email) { email = nome.toLowerCase(); nome = ""; }
  const senha = String(req.body.senha || "");
  try {
    let r;
    if (nome) {
      r = await db.query("SELECT * FROM estudios WHERE lower(nome) = lower($1)", [nome]);
      if (r.rows.length > 1) {
        return res.status(400).json({ erro: "Tem mais de um estúdio com esse nome. Entre com o e-mail do estúdio." });
      }
    } else if (email) {
      r = await db.query("SELECT * FROM estudios WHERE email = $1", [email]);
    } else {
      return res.status(400).json({ erro: "Digite o nome do estúdio ou o e-mail e a senha." });
    }
    const estudio = r.rows[0];
    if (!estudio || !(await bcrypt.compare(senha, estudio.senha_hash))) {
      return res.status(401).json({ erro: "Nome do estúdio, e-mail ou senha errados." });
    }
    // Sem aceitar os Termos de Uso, não dá para entrar no estúdio.
    if (!(req.body.aceito_termos === true || req.body.aceito_termos === "true" || req.body.aceito_termos === "on")) {
      return res.status(400).json({ erro: "Para entrar no estúdio, marque que você leu e aceitou os Termos de Uso e a Política de Privacidade." });
    }
    await db.query("UPDATE estudios SET ultimo_acesso = now(), aceito_termos = TRUE WHERE id = $1", [estudio.id]);
    res.setHeader("Set-Cookie", cookieLogin(estudio.id, aceitouCookiesNoPedido(req)));
    res.json({ estudio: { id: estudio.id, nome: estudio.nome, email: estudio.email } });
  } catch (erro) { res.status(500).json({ erro: "Não deu para entrar agora." }); }
});

app.post("/api/estudios/sair", (req, res) => {
  res.setHeader("Set-Cookie", cookieSessao("", 0));
  res.json({ ok: true });
});

app.get("/api/estudios/eu", exigirLogin, (req, res) => res.json({ estudio: req.estudio }));

// Completar ou corrigir o cadastro do estúdio (Ajustes). Serve para
// quem criou o estúdio antes das perguntas novas existirem.
app.patch("/api/estudios/eu", exigirLogin, async (req, res) => {
  const db = bancoOuErro(res); if (!db) return;
  const telefone = String(req.body.telefone || "").trim().slice(0, 30) || null;
  const sobre = String(req.body.sobre || "").trim().slice(0, 500) || null;
  const tipoJogo = ["Ação", "Aventura", "Puzzle", "Corrida", "Cartas", "Outros"].includes(String(req.body.tipo_jogo || "")) ? String(req.body.tipo_jogo) : null;
  const siteRedeSocial = String(req.body.site_rede_social || "").trim().slice(0, 200) || null;
  const equipeTamanho = ["Só eu", "2 a 3 pessoas", "4 a 10 pessoas", "Mais de 10 pessoas"].includes(String(req.body.equipe_tamanho || "")) ? String(req.body.equipe_tamanho) : null;
  const idadeNum = parseInt(String(req.body.idade || ""), 10);
  const idade = Number.isInteger(idadeNum) && idadeNum >= 1 && idadeNum <= 120 ? idadeNum : null;
  if (req.body.idade !== undefined && req.body.idade !== "" && req.body.idade !== null && idade === null) {
    return res.status(400).json({ erro: "Diga uma idade válida." });
  }
  if (idade !== null && idade < 18) {
    return res.status(400).json({ erro: "Menor de 18 anos precisa de um responsável maior de 18 anos." });
  }
  const experiencia = String(req.body.experiencia || "").trim().slice(0, 500) || null;
  const marcaRegistrada = ["Sim", "Não", "Em processo"].includes(String(req.body.marca_registrada || "")) ? String(req.body.marca_registrada) : null;
  try {
    const r = await db.query(
      `UPDATE estudios SET telefone = COALESCE($1, telefone), sobre = COALESCE($2, sobre),
        tipo_jogo = COALESCE($3, tipo_jogo), site_rede_social = COALESCE($4, site_rede_social),
        equipe_tamanho = COALESCE($5, equipe_tamanho), idade = COALESCE($6, idade),
        experiencia = COALESCE($7, experiencia), marca_registrada = COALESCE($8, marca_registrada)
       WHERE id = $9 RETURNING id, nome, email, telefone, sobre, tipo_jogo, site_rede_social, equipe_tamanho, idade, experiencia, marca_registrada, aceito_termos, criado_em`,
      [telefone, sobre, tipoJogo, siteRedeSocial, equipeTamanho, idade, experiencia, marcaRegistrada, req.estudio.id]);
    res.json({ estudio: r.rows[0] });
  } catch (erro) { res.status(500).json({ erro: "Não deu para salvar o cadastro." }); }
});

// Meus jogos (do estúdio logado), com plays e comissão resumida.
app.get("/api/estudios/eu/jogos", exigirLogin, async (req, res) => {
  const db = bancoOuErro(res); if (!db) return;
  try {
    const r = await db.query(
      `SELECT j.*, (SELECT COUNT(*) FROM plays p WHERE p.jogo_id = j.id AND p.valido) AS plays,
              (SELECT COUNT(*) FROM curtidas c WHERE c.jogo_id = j.id) AS curtidas
       FROM jogos j WHERE j.estudio_id = $1 ORDER BY j.criado_em DESC`, [req.estudio.id]);
    res.json({ jogos: r.rows });
  } catch (erro) { res.status(500).json({ erro: "Não deu para listar seus jogos." }); }
});

// Minha comissão (do estúdio logado): quanto está amadurecendo,
// quanto já está disponível e quanto já foi pago.
app.get("/api/estudios/eu/comissao", exigirLogin, async (req, res) => {
  const db = bancoOuErro(res); if (!db) return;
  try {
    // Amadureceu? Quem completou 7 dias vira "disponivel" sozinho.
    await db.query("UPDATE comissao SET status = 'disponivel' WHERE estudio_id = $1 AND status = 'amadurecendo' AND data_liberacao <= CURRENT_DATE", [req.estudio.id]);
    const r = await db.query(
      `SELECT status, COUNT(*) AS quantidade, COALESCE(SUM(valor_centavos), 0) AS centavos
       FROM comissao WHERE estudio_id = $1 GROUP BY status`, [req.estudio.id]);
    res.json({ resumo: r.rows, saque_minimo_centavos: SAQUE_MINIMO_CENTAVOS });
  } catch (erro) { res.status(500).json({ erro: "Não deu para ver sua comissão." }); }
});

// Pedir saque via Pix (só com saldo disponível acima do mínimo).
app.post("/api/estudios/eu/saques", exigirLogin, async (req, res) => {
  const db = bancoOuErro(res); if (!db) return;
  const valor = parseInt(req.body.valor_centavos || "0", 10);
  const chavePix = String(req.body.chave_pix || "").trim().slice(0, 200);
  const tipoChave = String(req.body.tipo_chave_pix || "outra");
  if (!valor || valor < SAQUE_MINIMO_CENTAVOS) {
    return res.status(400).json({ erro: `O saque mínimo é R$ ${(SAQUE_MINIMO_CENTAVOS / 100).toFixed(2).replace(".", ",")}.` });
  }
  if (!chavePix) return res.status(400).json({ erro: "Digite sua chave Pix." });
  try {
    const saldo = await db.query(
      "SELECT COALESCE(SUM(valor_centavos), 0) AS total FROM comissao WHERE estudio_id = $1 AND status = 'disponivel'",
      [req.estudio.id]);
    if (Number(saldo.rows[0].total) < valor) {
      return res.status(400).json({ erro: "Seu saldo disponível é menor que esse valor." });
    }
    // Trava o dinheiro: marca como "pago" só os lançamentos usados
    // para cobrir o valor do saque, do mais antigo para o mais novo.
    // O que sobrar continua "disponivel" para sacar depois.
    await db.query("BEGIN");
    const disponiveis = await db.query(
      `SELECT id, valor_centavos FROM comissao
       WHERE estudio_id = $1 AND status = 'disponivel' ORDER BY criado_em ASC`,
      [req.estudio.id]);
    let soma = 0;
    const idsUsados = [];
    for (const linha of disponiveis.rows) {
      if (soma >= valor) break;
      idsUsados.push(linha.id);
      soma += Number(linha.valor_centavos);
    }
    if (idsUsados.length) {
      await db.query("UPDATE comissao SET status = 'pago' WHERE id = ANY($1::int[])", [idsUsados]);
    }
    const saque = await db.query(
      `INSERT INTO saques (estudio_id, valor_centavos, chave_pix, tipo_chave_pix)
       VALUES ($1, $2, $3, $4) RETURNING id, valor_centavos, status, criado_em`,
      [req.estudio.id, valor, chavePix, ["cpf", "cnpj", "email", "telefone", "aleatoria", "outra"].includes(tipoChave) ? tipoChave : "outra"]);
    await db.query("COMMIT");
    res.status(201).json({ saque: saque.rows[0], aviso: "Pedido enviado. A dona revisa e paga pelo Pix. Não é automático." });
  } catch (erro) {
    await db.query("ROLLBACK").catch(() => {});
    res.status(500).json({ erro: "Não deu para pedir o saque." });
  }
});

// ------------------------------------------------------------
// API — PUBLICAR JOGO (estúdio logado; HTML ou .zip até 45 MB)
// Cada publicação cria uma NOVA VERSÃO e guarda a antiga.
// ------------------------------------------------------------
app.post("/api/jogos", exigirLogin, uploadJogo, async (req, res) => {
  const db = bancoOuErro(res); if (!db) return;
  try {
    const nome = String(req.body.nome || "").trim().slice(0, 120);
    const descricao = String(req.body.descricao || "").trim();
    const categoria = String(req.body.categoria || "Outros").trim().slice(0, 60);
    const comoJogar = String(req.body.como_jogar || "").trim().slice(0, 1000);
    const idade = ["Livre", "10+", "12+", "14+", "16+", "18+"].includes(String(req.body.idade_recomendada || "")) ? String(req.body.idade_recomendada) : "Livre";
    const controle = ["Só toque", "Teclado e toque", "Teclado"].includes(String(req.body.controle || "")) ? String(req.body.controle) : "Só toque";
    const jogadores = ["Só 1 jogador", "2 jogadores", "Vários jogadores"].includes(String(req.body.jogadores || "")) ? String(req.body.jogadores) : "Só 1 jogador";
    const temSom = ["Sim", "Não"].includes(String(req.body.tem_som || "")) ? String(req.body.tem_som) : "Sim";
    const funcionaOffline = ["Sim", "Não", "Não sei"].includes(String(req.body.funciona_offline || "")) ? String(req.body.funciona_offline) : "Não sei";
    const versaoJogo = String(req.body.versao_jogo || "").trim().slice(0, 20) || "1.0";
    if (!req.estudio.aceito_termos) {
      return res.status(403).json({ erro: "Para publicar um jogo, aceite os Termos de Uso e a Política de Privacidade. Saia do estúdio e entre de novo marcando a caixinha." });
    }
    if (!nome) return res.status(400).json({ erro: "O jogo precisa de um nome." });
    if (!descricao && !req.body.jogo_id) return res.status(400).json({ erro: "Escreva uma descrição para o jogo. O Google AdSense exige descrição em cada jogo." });
    if (!comoJogar && !req.body.jogo_id) return res.status(400).json({ erro: "Explique como se joga, em poucas linhas." });
    if (String(req.body.declaracao_direito || "") !== "on" && String(req.body.declaracao_direito || "") !== "true") {
      return res.status(400).json({ erro: "Marque a declaração de que o jogo é seu ou que você tem o direito de publicar ele." });
    }
    if (String(req.body.declaracao_conteudo || "") !== "on" && String(req.body.declaracao_conteudo || "") !== "true") {
      return res.status(400).json({ erro: "Marque a declaração de que o jogo não tem conteúdo adulto, violento, ilegal, de ódio ou que engane o jogador." });
    }
    const arquivoJogo = (req.files && req.files.arquivo && req.files.arquivo[0]) || (req.files && req.files.arquivo_gerenciador && req.files.arquivo_gerenciador[0]) || null;
    if (!arquivoJogo) return res.status(400).json({ erro: "Envie o arquivo do jogo (.html ou .zip)." });
    const tipo = arquivoJogo.originalname.toLowerCase().endsWith(".zip") ? "zip" : "html";
    // Ícone e banner (opcionais, até 2 MB cada): viram data URL e ficam
    // guardados nas colunas icone_url e banner_url da tabela jogos.
    function dataUrlImagem(f) {
      if (!f) return null;
      if (f.size > MAX_IMAGEM_BYTES) return "grande";
      return "data:" + (f.mimetype || "image/png") + ";base64," + f.buffer.toString("base64");
    }
    const iconeUrl = dataUrlImagem(req.files && req.files.icone && req.files.icone[0]);
    if (iconeUrl === "grande") return res.status(400).json({ erro: "O ícone passa de 2 MB. Escolha uma imagem menor." });
    const bannerUrl = dataUrlImagem(req.files && req.files.banner && req.files.banner[0]);
    if (bannerUrl === "grande") return res.status(400).json({ erro: "O banner passa de 2 MB. Escolha uma imagem menor." });
    const jogoId = req.body.jogo_id ? Number(req.body.jogo_id) : null;

    await db.query("BEGIN");
    let id = jogoId;
    if (id) {
      // Atualizar jogo que já é meu: só o próprio estúdio (ou a dona) pode.
      // REVISÃO: atualizar também manda o jogo para revisão de novo.
      // Ele some da vitrine até a dona aprovar a versão nova.
      const dono = await db.query("SELECT estudio_id FROM jogos WHERE id = $1", [id]);
      if (!dono.rows[0]) { await db.query("ROLLBACK"); return res.status(404).json({ erro: "Jogo não encontrado." }); }
      if (dono.rows[0].estudio_id !== req.estudio.id && req.estudio.email.toLowerCase() !== DONA_EMAIL) {
        await db.query("ROLLBACK"); return res.status(403).json({ erro: "Esse jogo não é do seu estúdio." });
      }
      await db.query("UPDATE jogos SET nome = $1, descricao = CASE WHEN $2 = '' THEN descricao ELSE $2 END, categoria = $3, como_jogar = CASE WHEN $4 = '' THEN como_jogar ELSE $4 END, idade_recomendada = $5, controle = $6, jogadores = $7, tem_som = $8, funciona_offline = $9, versao_jogo = $10, icone_url = CASE WHEN $11 = '' THEN icone_url ELSE $11 END, banner_url = CASE WHEN $12 = '' THEN banner_url ELSE $12 END, revisao_status = 'em_revisao', revisao_motivo = NULL, revisado_em = NULL, revisado_por = NULL, atualizado_em = now() WHERE id = $13",
        [nome, descricao, categoria, comoJogar, idade, controle, jogadores, temSom, funcionaOffline, versaoJogo, iconeUrl || "", bannerUrl || "", id]);
    } else {
      // REVISÃO: jogo novo nasce "em_revisao". Ele NÃO aparece na
      // vitrine até a dona aprovar, mesmo com status 'no_ar'.
      const novo = await db.query(
        "INSERT INTO jogos (estudio_id, nome, descricao, categoria, como_jogar, idade_recomendada, controle, jogadores, tem_som, funciona_offline, versao_jogo, icone_url, banner_url, revisao_status) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, 'em_revisao') RETURNING id",
        [req.estudio.id, nome, descricao, categoria, comoJogar, idade, controle, jogadores, temSom, funcionaOffline, versaoJogo, iconeUrl, bannerUrl]);
      id = novo.rows[0].id;
    }
    const v = await db.query("SELECT COALESCE(MAX(numero), 0) + 1 AS proximo FROM versoes_jogo WHERE jogo_id = $1", [id]);
    await db.query(
      `INSERT INTO versoes_jogo (jogo_id, numero, tipo_arquivo, nome_arquivo, tamanho_bytes, conteudo_html, arquivo_zip)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [id, v.rows[0].proximo, tipo, arquivoJogo.originalname, arquivoJogo.size,
       tipo === "html" ? arquivoJogo.buffer.toString("utf-8") : null,
       tipo === "zip" ? arquivoJogo.buffer : null]);
    await db.query("COMMIT");
    res.status(201).json({ ok: true, jogo_id: id, versao: v.rows[0].proximo, revisao_status: "em_revisao", aviso: "Seu jogo foi enviado para revisão. Ele aparece na loja depois que a dona aprovar." });
  } catch (erro) {
    await db.query("ROLLBACK").catch(() => {});
    if (erro.message && erro.message.includes("45")) return res.status(413).json({ erro: "O arquivo passa de 45 MB." });
    res.status(500).json({ erro: "Não deu para publicar o jogo." });
  }
});

// Erro do upload (arquivo grande demais ou tipo errado).
app.use((erro, req, res, next) => {
  if (erro && erro.code === "LIMIT_FILE_SIZE") return res.status(413).json({ erro: "O arquivo passa de 45 MB." });
  if (erro && (/Só vale arquivo/.test(erro.message) || /precisam ser imagem/.test(erro.message))) return res.status(400).json({ erro: erro.message });
  next(erro);
});

// ------------------------------------------------------------
// API — PAINEL DA DONA (só wxgames.oficial@gmail.com)
// ------------------------------------------------------------
app.get("/api/painel/estudios", exigirLogin, exigirDona, async (req, res) => {
  const db = bancoOuErro(res); if (!db) return;
  try {
    const r = await db.query(
      `SELECT e.id, e.nome, e.email, e.telefone, e.sobre, e.tipo_jogo, e.site_rede_social, e.equipe_tamanho, e.idade, e.experiencia, e.marca_registrada, e.criado_em,
              (SELECT COUNT(*) FROM jogos j WHERE j.estudio_id = e.id) AS jogos
       FROM estudios e ORDER BY e.criado_em DESC`);
    res.json({ estudios: r.rows });
  } catch (erro) { res.status(500).json({ erro: "Não deu para listar os estúdios." }); }
});

app.get("/api/painel/saques", exigirLogin, exigirDona, async (req, res) => {
  const db = bancoOuErro(res); if (!db) return;
  try {
    const r = await db.query(
      `SELECT s.*, e.nome AS estudio, e.email FROM saques s
       JOIN estudios e ON e.id = s.estudio_id ORDER BY s.criado_em DESC`);
    res.json({ saques: r.rows });
  } catch (erro) { res.status(500).json({ erro: "Não deu para listar os saques." }); }
});

// Dona muda o status de um saque (aprovado / pago / recusado).
app.patch("/api/painel/saques/:id", exigirLogin, exigirDona, async (req, res) => {
  const db = bancoOuErro(res); if (!db) return;
  const status = String(req.body.status || "");
  if (!["aprovado", "pago", "recusado"].includes(status)) return res.status(400).json({ erro: "Status inválido." });
  try {
    await db.query("UPDATE saques SET status = $1, motivo_recusa = $2, resolvido_em = now() WHERE id = $3",
      [status, req.body.motivo_recusa || null, req.params.id]);
    res.json({ ok: true });
  } catch (erro) { res.status(500).json({ erro: "Não deu para atualizar o saque." }); }
});

// ------------------------------------------------------------
// REVISÃO DE JOGOS — só a dona aprova ou recusa.
// ------------------------------------------------------------
// Lista para a dona: primeiro os jogos esperando revisão, depois
// os já decididos (aprovados e recusados), do mais novo ao mais velho.
app.get("/api/painel/revisao", exigirLogin, exigirDona, async (req, res) => {
  const db = bancoOuErro(res); if (!db) return;
  try {
    const r = await db.query(
      `SELECT j.id, j.nome, j.descricao, j.categoria, j.como_jogar, j.idade_recomendada, j.controle,
              j.status, j.revisao_status, j.revisao_motivo, j.revisado_em, j.criado_em,
              e.nome AS estudio, e.email AS estudio_email,
              (SELECT numero FROM versoes_jogo v WHERE v.jogo_id = j.id ORDER BY numero DESC LIMIT 1) AS versao_atual
       FROM jogos j JOIN estudios e ON e.id = j.estudio_id
       ORDER BY CASE j.revisao_status WHEN 'em_revisao' THEN 0 WHEN 'recusado' THEN 1 ELSE 2 END,
                j.criado_em DESC`);
    res.json({ jogos: r.rows });
  } catch (erro) { res.status(500).json({ erro: "Não deu para listar os jogos em revisão." }); }
});

// Dona aprova ou recusa um jogo. Recusar exige motivo: o estúdio vê
// o motivo na tela dele. Aprovar coloca o jogo no ar na hora.
app.patch("/api/painel/jogos/:id/revisao", exigirLogin, exigirDona, async (req, res) => {
  const db = bancoOuErro(res); if (!db) return;
  const decisao = String(req.body.decisao || "");
  if (!["aprovado", "recusado"].includes(decisao)) return res.status(400).json({ erro: "Decisão inválida: escolha aprovar ou recusar." });
  const motivo = String(req.body.motivo || "").trim().slice(0, 500) || null;
  if (decisao === "recusado" && !motivo) {
    return res.status(400).json({ erro: "Para recusar, escreva o motivo. O estúdio vai ver o motivo." });
  }
  try {
    const r = await db.query(
      `UPDATE jogos SET revisao_status = $1, revisao_motivo = $2, revisado_em = now(), revisado_por = $3,
              status = CASE WHEN $1 = 'aprovado' THEN 'no_ar' WHEN $1 = 'recusado' THEN 'oculto' ELSE status END,
              atualizado_em = now() WHERE id = $4 RETURNING id, nome, revisao_status`,
      [decisao, motivo, req.estudio.email, req.params.id]);
    if (!r.rows[0]) return res.status(404).json({ erro: "Jogo não encontrado." });
    res.json({ ok: true, jogo: r.rows[0] });
  } catch (erro) { res.status(500).json({ erro: "Não deu para decidir a revisão." }); }
});

// Dona esconde, tira do ar ou apaga qualquer jogo.
// ATENÇÃO: colocar um jogo "no_ar" aqui NÃO burla a revisão:
// a vitrine só mostra jogos com revisao_status = 'aprovado'.
// Para um jogo em revisão ou recusado aparecer, a dona tem que
// aprovar na revisão (rota acima).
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
  try {
    await db.query("DELETE FROM jogos WHERE id = $1", [req.params.id]);
    res.json({ ok: true });
  } catch (erro) { res.status(500).json({ erro: "Não deu para apagar o jogo." }); }
});

// ------------------------------------------------------------
// Liga o servidor.
// ------------------------------------------------------------
app.listen(PORT, () => {
  console.log(`WX STORE no ar na porta ${PORT}. Banco configurado: ${Boolean(DATABASE_URL)}`);
});
  const nome = String(req.body.nome || "").trim().slice(0, 100);
  const email = String(req.body.email || "").trim().toLowerCase().slice(0, 200);
  const senha = String(req.body.senha || "");
  const telefone = String(req.body.telefone || "").trim().slice(0, 30);
  const sobre = String(req.body.sobre || "").trim().slice(0, 500) || null;
  const tipoJogo = ["Ação", "Aventura", "Puzzle", "Corrida", "Cartas", "Outros"].includes(String(req.body.tipo_jogo || "")) ? String(req.body.tipo_jogo) : null;
  const siteRedeSocial = String(req.body.site_rede_social || "").trim().slice(0, 200) || null;
  const equipeTamanho = ["Só eu", "2 a 3 pessoas", "4 a 10 pessoas", "Mais de 10 pessoas"].includes(String(req.body.equipe_tamanho || "")) ? String(req.body.equipe_tamanho) : null;
  const idadeNum = parseInt(String(req.body.idade || ""), 10);
  const idade = Number.isInteger(idadeNum) && idadeNum >= 1 && idadeNum <= 120 ? idadeNum : null;
  const experiencia = String(req.body.experiencia || "").trim().slice(0, 500) || null;
  const marcaRegistrada = ["Sim", "Não", "Em processo"].includes(String(req.body.marca_registrada || "")) ? String(req.body.marca_registrada) : null;
  if (!nome || !email.includes("@") || senha.length < 6) {
    return res.status(400).json({ erro: "Preencha nome, um e-mail válido e uma senha com 6 letras ou mais." });
  }
  if (!equipeTamanho) {
    return res.status(400).json({ erro: "Diga quantas pessoas tem na equipe do estúdio." });
  }
  if (!idade) {
    return res.status(400).json({ erro: "Diga a sua idade." });
  }
  if (idade < 18) {
    return res.status(400).json({ erro: "Menor de 18 anos precisa de um responsável maior de 18 anos para criar o estúdio." });
  }
  if (!marcaRegistrada) {
    return res.status(400).json({ erro: "Diga se o estúdio tem marca registrada." });
  }
  // Sem aceitar os Termos de Uso, não dá para criar o estúdio.
  if (!(req.body.aceito_termos === true || req.body.aceito_termos === "true" || req.body.aceito_termos === "on")) {
    return res.status(400).json({ erro: "Para criar o estúdio, marque que você leu e aceitou os Termos de Uso e a Política de Privacidade." });
  }
  try {
    const senhaHash = await bcrypt.hash(senha, 10);
    const r = await db.query(
      "INSERT INTO estudios (nome, email, senha_hash, telefone, sobre, tipo_jogo, site_rede_social, equipe_tamanho, idade, experiencia, marca_registrada, aceito_termos) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, TRUE) RETURNING id, nome, email",
      [nome, email, senhaHash, telefone || null, sobre, tipoJogo, siteRedeSocial, equipeTamanho, idade, experiencia, marcaRegistrada]);
    res.setHeader("Set-Cookie", cookieLogin(r.rows[0].id, aceitouCookiesNoPedido(req)));
    res.status(201).json({ estudio: r.rows[0] });
  } catch (erro) {
    if (erro.code === "23505") return res.status(409).json({ erro: "Esse e-mail já tem um estúdio. Entre com a senha." });
    res.status(500).json({ erro: "Não deu para criar o estúdio." });
  }
});

app.post("/api/estudios/entrar", async (req, res) => {
  const db = bancoOuErro(res); if (!db) return;
  // Entrada é com o NOME DO ESTÚDIO ou o E-MAIL + senha, num campo só.
  // Se o valor tem @, é e-mail; se não tem, é nome. O e-mail continua
  // valendo como alternativa (para quem já tem estúdio e lembra do e-mail).
  let nome = String(req.body.nome || "").trim();
  let email = String(req.body.email || "").trim().toLowerCase();
  if (nome.includes("@") && !email) { email = nome.toLowerCase(); nome = ""; }
  const senha = String(req.body.senha || "");
  try {
    let r;
    if (nome) {
      r = await db.query("SELECT * FROM estudios WHERE lower(nome) = lower($1)", [nome]);
      if (r.rows.length > 1) {
        return res.status(400).json({ erro: "Tem mais de um estúdio com esse nome. Entre com o e-mail do estúdio." });
      }
    } else if (email) {
      r = await db.query("SELECT * FROM estudios WHERE email = $1", [email]);
    } else {
      return res.status(400).json({ erro: "Digite o nome do estúdio ou o e-mail e a senha." });
    }
    const estudio = r.rows[0];
    if (!estudio || !(await bcrypt.compare(senha, estudio.senha_hash))) {
      return res.status(401).json({ erro: "Nome do estúdio, e-mail ou senha errados." });
    }
    // Sem aceitar os Termos de Uso, não dá para entrar no estúdio.
    if (!(req.body.aceito_termos === true || req.body.aceito_termos === "true" || req.body.aceito_termos === "on")) {
      return res.status(400).json({ erro: "Para entrar no estúdio, marque que você leu e aceitou os Termos de Uso e a Política de Privacidade." });
    }
    await db.query("UPDATE estudios SET ultimo_acesso = now(), aceito_termos = TRUE WHERE id = $1", [estudio.id]);
    res.setHeader("Set-Cookie", cookieLogin(estudio.id, aceitouCookiesNoPedido(req)));
    res.json({ estudio: { id: estudio.id, nome: estudio.nome, email: estudio.email } });
  } catch (erro) { res.status(500).json({ erro: "Não deu para entrar agora." }); }
});

app.post("/api/estudios/sair", (req, res) => {
  res.setHeader("Set-Cookie", cookieSessao("", 0));
  res.json({ ok: true });
});

app.get("/api/estudios/eu", exigirLogin, (req, res) => res.json({ estudio: req.estudio }));

// Completar ou corrigir o cadastro do estúdio (Ajustes). Serve para
// quem criou o estúdio antes das perguntas novas existirem.
app.patch("/api/estudios/eu", exigirLogin, async (req, res) => {
  const db = bancoOuErro(res); if (!db) return;
  const telefone = String(req.body.telefone || "").trim().slice(0, 30) || null;
  const sobre = String(req.body.sobre || "").trim().slice(0, 500) || null;
  const tipoJogo = ["Ação", "Aventura", "Puzzle", "Corrida", "Cartas", "Outros"].includes(String(req.body.tipo_jogo || "")) ? String(req.body.tipo_jogo) : null;
  const siteRedeSocial = String(req.body.site_rede_social || "").trim().slice(0, 200) || null;
  const equipeTamanho = ["Só eu", "2 a 3 pessoas", "4 a 10 pessoas", "Mais de 10 pessoas"].includes(String(req.body.equipe_tamanho || "")) ? String(req.body.equipe_tamanho) : null;
  const idadeNum = parseInt(String(req.body.idade || ""), 10);
  const idade = Number.isInteger(idadeNum) && idadeNum >= 1 && idadeNum <= 120 ? idadeNum : null;
  if (req.body.idade !== undefined && req.body.idade !== "" && req.body.idade !== null && idade === null) {
    return res.status(400).json({ erro: "Diga uma idade válida." });
  }
  if (idade !== null && idade < 18) {
    return res.status(400).json({ erro: "Menor de 18 anos precisa de um responsável maior de 18 anos." });
  }
  const experiencia = String(req.body.experiencia || "").trim().slice(0, 500) || null;
  const marcaRegistrada = ["Sim", "Não", "Em processo"].includes(String(req.body.marca_registrada || "")) ? String(req.body.marca_registrada) : null;
  try {
    const r = await db.query(
      `UPDATE estudios SET telefone = COALESCE($1, telefone), sobre = COALESCE($2, sobre),
        tipo_jogo = COALESCE($3, tipo_jogo), site_rede_social = COALESCE($4, site_rede_social),
        equipe_tamanho = COALESCE($5, equipe_tamanho), idade = COALESCE($6, idade),
        experiencia = COALESCE($7, experiencia), marca_registrada = COALESCE($8, marca_registrada)
       WHERE id = $9 RETURNING id, nome, email, telefone, sobre, tipo_jogo, site_rede_social, equipe_tamanho, idade, experiencia, marca_registrada, aceito_termos, criado_em`,
      [telefone, sobre, tipoJogo, siteRedeSocial, equipeTamanho, idade, experiencia, marcaRegistrada, req.estudio.id]);
    res.json({ estudio: r.rows[0] });
  } catch (erro) { res.status(500).json({ erro: "Não deu para salvar o cadastro." }); }
});

// Meus jogos (do estúdio logado), com plays e comissão resumida.
app.get("/api/estudios/eu/jogos", exigirLogin, async (req, res) => {
  const db = bancoOuErro(res); if (!db) return;
      // Ele some da vitrine até a dona aprovar a versão nova.
      const dono = await db.query("SELECT estudio_id FROM jogos WHERE id = $1", [id]);
      if (!dono.rows[0]) { await db.query("ROLLBACK"); return res.status(404).json({ erro: "Jogo não encontrado." }); }
      if (dono.rows[0].estudio_id !== req.estudio.id && req.estudio.email.toLowerCase() !== DONA_EMAIL) {
        await db.query("ROLLBACK"); return res.status(403).json({ erro: "Esse jogo não é do seu estúdio." });
      }
      await db.query("UPDATE jogos SET nome = $1, descricao = CASE WHEN $2 = '' THEN descricao ELSE $2 END, categoria = $3, como_jogar = CASE WHEN $4 = '' THEN como_jogar ELSE $4 END, idade_recomendada = $5, controle = $6, jogadores = $7, tem_som = $8, funciona_offline = $9, versao_jogo = $10, icone_url = CASE WHEN $11 = '' THEN icone_url ELSE $11 END, banner_url = CASE WHEN $12 = '' THEN banner_url ELSE $12 END, revisao_status = 'em_revisao', revisao_motivo = NULL, revisado_em = NULL, revisado_por = NULL, atualizado_em = now() WHERE id = $13",
        [nome, descricao, categoria, comoJogar, idade, controle, jogadores, temSom, funcionaOffline, versaoJogo, iconeUrl || "", bannerUrl || "", id]);
    } else {
      // REVISÃO: jogo novo nasce "em_revisao". Ele NÃO aparece na
      // vitrine até a dona aprovar, mesmo com status 'no_ar'.
      const novo = await db.query(
        "INSERT INTO jogos (estudio_id, nome, descricao, categoria, como_jogar, idade_recomendada, controle, jogadores, tem_som, funciona_offline, versao_jogo, icone_url, banner_url, revisao_status) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, 'em_revisao') RETURNING id",
        [req.estudio.id, nome, descricao, categoria, comoJogar, idade, controle, jogadores, temSom, funcionaOffline, versaoJogo, iconeUrl, bannerUrl]);
      id = novo.rows[0].id;
    }
    const v = await db.query("SELECT COALESCE(MAX(numero), 0) + 1 AS proximo FROM versoes_jogo WHERE jogo_id = $1", [id]);
    await db.query(
      `INSERT INTO versoes_jogo (jogo_id, numero, tipo_arquivo, nome_arquivo, tamanho_bytes, conteudo_html, arquivo_zip)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [id, v.rows[0].proximo, tipo, arquivoJogo.originalname, arquivoJogo.size,
       tipo === "html" ? arquivoJogo.buffer.toString("utf-8") : null,
       tipo === "zip" ? arquivoJogo.buffer : null]);
    await db.query("COMMIT");
    res.status(201).json({ ok: true, jogo_id: id, versao: v.rows[0].proximo, revisao_status: "em_revisao", aviso: "Seu jogo foi enviado para revisão. Ele aparece na loja depois que a dona aprovar." });
  } catch (erro) {
    await db.query("ROLLBACK").catch(() => {});
    if (erro.message && erro.message.includes("45")) return res.status(413).json({ erro: "O arquivo passa de 45 MB." });
    res.status(500).json({ erro: "Não deu para publicar o jogo." });
  }
});

// Erro do upload (arquivo grande demais ou tipo errado).
app.use((erro, req, res, next) => {
  if (erro && erro.code === "LIMIT_FILE_SIZE") return res.status(413).json({ erro: "O arquivo passa de 45 MB." });
  if (erro && (/Só vale arquivo/.test(erro.message) || /precisam ser imagem/.test(erro.message))) return res.status(400).json({ erro: erro.message });
  next(erro);
});

// ------------------------------------------------------------
// API — PAINEL DA DONA (só wxgames.oficial@gmail.com)
// ------------------------------------------------------------
app.get("/api/painel/estudios", exigirLogin, exigirDona, async (req, res) => {
  const db = bancoOuErro(res); if (!db) return;
  try {
    const r = await db.query(
      `SELECT e.id, e.nome, e.email, e.telefone, e.sobre, e.tipo_jogo, e.site_rede_social, e.equipe_tamanho, e.idade, e.experiencia, e.marca_registrada, e.criado_em,
              (SELECT COUNT(*) FROM jogos j WHERE j.estudio_id = e.id) AS jogos
       FROM estudios e ORDER BY e.criado_em DESC`);
    res.json({ estudios: r.rows });
  } catch (erro) { res.status(500).json({ erro: "Não deu para listar os estúdios." }); }
});

app.get("/api/painel/saques", exigirLogin, exigirDona, async (req, res) => {
  const db = bancoOuErro(res); if (!db) return;
  try {
    const r = await db.query(
      `SELECT s.*, e.nome AS estudio, e.email FROM saques s
       JOIN estudios e ON e.id = s.estudio_id ORDER BY s.criado_em DESC`);
    res.json({ saques: r.rows });
  } catch (erro) { res.status(500).json({ erro: "Não deu para listar os saques." }); }
});

// Dona muda o status de um saque (aprovado / pago / recusado).
app.patch("/api/painel/saques/:id", exigirLogin, exigirDona, async (req, res) => {
  const db = bancoOuErro(res); if (!db) return;
  const status = String(req.body.status || "");
  if (!["aprovado", "pago", "recusado"].includes(status)) return res.status(400).json({ erro: "Status inválido." });
  try {
    await db.query("UPDATE saques SET status = $1, motivo_recusa = $2, resolvido_em = now() WHERE id = $3",
      [status, req.body.motivo_recusa || null, req.params.id]);
    res.json({ ok: true });
  } catch (erro) { res.status(500).json({ erro: "Não deu para atualizar o saque." }); }
});

// ------------------------------------------------------------
// REVISÃO DE JOGOS — só a dona aprova ou recusa.
// ------------------------------------------------------------
// Lista para a dona: primeiro os jogos esperando revisão, depois
// os já decididos (aprovados e recusados), do mais novo ao mais velho.
app.get("/api/painel/revisao", exigirLogin, exigirDona, async (req, res) => {
  const db = bancoOuErro(res); if (!db) return;
  try {
    const r = await db.query(
      `SELECT j.id, j.nome, j.descricao, j.categoria, j.como_jogar, j.idade_recomendada, j.controle,
              j.status, j.revisao_status, j.revisao_motivo, j.revisado_em, j.criado_em,
              e.nome AS estudio, e.email AS estudio_email,
              (SELECT numero FROM versoes_jogo v WHERE v.jogo_id = j.id ORDER BY numero DESC LIMIT 1) AS versao_atual
       FROM jogos j JOIN estudios e ON e.id = j.estudio_id
       ORDER BY CASE j.revisao_status WHEN 'em_revisao' THEN 0 WHEN 'recusado' THEN 1 ELSE 2 END,
                j.criado_em DESC`);
    res.json({ jogos: r.rows });
  } catch (erro) { res.status(500).json({ erro: "Não deu para listar os jogos em revisão." }); }
});

// Dona aprova ou recusa um jogo. Recusar exige motivo: o estúdio vê
// o motivo na tela dele. Aprovar coloca o jogo no ar na hora.
app.patch("/api/painel/jogos/:id/revisao", exigirLogin, exigirDona, async (req, res) => {
  const db = bancoOuErro(res); if (!db) return;
  const decisao = String(req.body.decisao || "");
  if (!["aprovado", "recusado"].includes(decisao)) return res.status(400).json({ erro: "Decisão inválida: escolha aprovar ou recusar." });
  const motivo = String(req.body.motivo || "").trim().slice(0, 500) || null;
  if (decisao === "recusado" && !motivo) {
    return res.status(400).json({ erro: "Para recusar, escreva o motivo. O estúdio vai ver o motivo." });
  }
  try {
    const r = await db.query(
      `UPDATE jogos SET revisao_status = $1, revisao_motivo = $2, revisado_em = now(), revisado_por = $3,
              status = CASE WHEN $1 = 'aprovado' THEN 'no_ar' WHEN $1 = 'recusado' THEN 'oculto' ELSE status END,
              atualizado_em = now() WHERE id = $4 RETURNING id, nome, revisao_status`,
      [decisao, motivo, req.estudio.email, req.params.id]);
    if (!r.rows[0]) return res.status(404).json({ erro: "Jogo não encontrado." });
    res.json({ ok: true, jogo: r.rows[0] });
  } catch (erro) { res.status(500).json({ erro: "Não deu para decidir a revisão." }); }
});

// Dona esconde, tira do ar ou apaga qualquer jogo.
// ATENÇÃO: colocar um jogo "no_ar" aqui NÃO burla a revisão:
// a vitrine só mostra jogos com revisao_status = 'aprovado'.
// Para um jogo em revisão ou recusado aparecer, a dona tem que
// aprovar na revisão (rota acima).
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
  try {
    await db.query("DELETE FROM jogos WHERE id = $1", [req.params.id]);
    res.json({ ok: true });
  } catch (erro) { res.status(500).json({ erro: "Não deu para apagar o jogo." }); }
});

// ------------------------------------------------------------
// Liga o servidor.
// ------------------------------------------------------------
app.listen(PORT, () => {
  console.log(`WX STORE no ar na porta ${PORT}. Banco configurado: ${Boolean(DATABASE_URL)}`);
});
