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
  pool = new Pool({
    connectionString: DATABASE_URL,
    ssl: { rejectUnauthorized: false },
    max: 5,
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

function assinar(texto) {
  return crypto.createHmac("sha256", SESSION_SECRET).update(texto).digest("hex");
}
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

const playsPorIp = new Map();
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
  if (pool) {
    try { await pool.query("SELECT 1"); banco = "ok"; }
    catch { banco = "erro"; }
  }
  res.json({ ok: true, servico: "wx-store", banco, hora: new Date().toISOString() });
});

app.get("/", (req, res) => res.sendFile(path.join(__dirname, "public", "index.html")));
app.get("/jogo", (req, res) => res.sendFile(path.join(__dirname, "public", "index.html")));

app.get("/auth/google", (req, res) => {
  res.send(`<!doctype html><html lang="pt-BR"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>Entrar com o Google — WX STORE</title>
<style>body{font-family:system-ui,sans-serif;max-width:640px;margin:32px auto;padding:0 16px;line-height:1.6}
a{display:inline-block;background:#111;color:#fff;padding:12px 18px;border-radius:10px;text-decoration:none}</style>
</head><body><h1>Entrar com o Google ainda não está ligado</h1>
<p>O botão "Continuar com o Google" ainda não funciona: ele precisaria de
uma conta do Google Cloud e de uma chave, que ainda não foram criadas.</p>
<p>Por enquanto, a entrada no estúdio é por <strong>e-mail + senha</strong>.
Volte para a loja e use "Entrar no estúdio".</p>
<p><a href="/">Voltar para a loja</a></p></body></html>`);
});

