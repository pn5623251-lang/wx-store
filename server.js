
// WX STORE — servidor da loja, fora do Muse.
// ============================================================
// O que ele faz:
//  1. Mostra a loja (a página em public/index.html).
//  2. Tem /saude para o Render saber que está vivo.
//  3. API da loja: listar jogos, ver um jogo, curtir, registrar play
//     (só vale depois de 30 segundos de jogo de verdade).
//  4. Estúdio: criar conta pelo formulário e entrar com o nome do
//     estúdio ou o e-mail + senha, publicar jogos de navegador,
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
const AdmZip = require("adm-zip");
const bcrypt = require("bcryptjs");
const multer = require("multer");
const { Pool } = require("pg");
const { Readable } = require("node:stream");

const app = express();
// Render fica na frente como proxy: sem isto, req.ip seria o IP do
// proxy e os limites por IP valeriam para todo mundo junto.
app.set("trust proxy", 1);
const PORT = process.env.PORT || 3000;
const BASE_URL = (process.env.BASE_URL || `http://localhost:${PORT}`).replace(/\/$/, "");
const DATABASE_URL = process.env.DATABASE_URL || "";
// SEGURANÇA: nunca usar frase conhecida como segredo de sessão.
// Se SESSION_SECRET faltar, for curto ou for o valor de exemplo antigo,
// geramos um segredo aleatório só deste processo: ninguém consegue
// forjar cookie de admin/estúdio, a vitrine pública continua no ar e
// o único efeito é todo mundo precisar entrar de novo após restart
// até a variável ser configurada no Render (mínimo 32 caracteres).
const SESSION_SECRET_ENV = process.env.SESSION_SECRET || "";
const SESSION_SECRET_FRACO = SESSION_SECRET_ENV.length < 32 || ["troque-esta-frase-no-render", "troque-por-uma-frase-longa-e-secreta"].includes(SESSION_SECRET_ENV);
const SESSION_SECRET = SESSION_SECRET_FRACO ? crypto.randomBytes(48).toString("hex") : SESSION_SECRET_ENV;
if (SESSION_SECRET_FRACO) {
  console.error("ERRO GRAVE DE CONFIGURAÇÃO: SESSION_SECRET ausente ou fraco (mínimo 32 caracteres). Usando segredo efêmero aleatório deste processo; configure SESSION_SECRET no Render. As sessões caem a cada restart até corrigir.");
}
const COOKIE_SEGURO = BASE_URL.startsWith("https://") || process.env.NODE_ENV === "production" || Boolean(process.env.RENDER);
const DONA_EMAIL = (process.env.DONA_EMAIL || "wxgames.oficial@gmail.com").toLowerCase();
const ADMIN_EMAIL = (process.env.ADMIN_EMAIL || DONA_EMAIL).trim().toLowerCase();
const EMAIL_FROM = process.env.EMAIL_FROM || "";
const RESEND_API_KEY = process.env.RESEND_API_KEY || "";
// Integração opcional com o WX Database (desligada sem WX_DATABASE_URL).
// A chave fica SÓ no servidor, nunca vai para o navegador.
const WX_DATABASE_URL = String(process.env.WX_DATABASE_URL || "").trim().replace(/\/$/, "");
const WX_DATABASE_API_KEY = process.env.WX_DATABASE_API_KEY || "";
const WX_DATABASE_TIMEOUT_MS = Math.min(30000, Math.max(500, parseInt(process.env.WX_DATABASE_TIMEOUT_MS || "5000", 10) || 5000));

// Cabeçalhos de segurança das páginas da loja. Sem CSP restritiva de
// script-src (não quebrar AdSense/YouTube): só frame-ancestors, para
// ninguém embutir a loja em outro site. O jogo de terceiro tem CSP
// própria e bem mais fechada na rota /jogar.
app.use((req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  res.setHeader("X-Frame-Options", "SAMEORIGIN");
  res.setHeader("Content-Security-Policy", "frame-ancestors 'self'");
  next();
});

// E-mails são auxiliares: uma falha no Resend nunca deve cancelar uma ação da loja.
async function enviarEmail({ para, assunto, texto, tipo = "automatico" }) {
  if (!RESEND_API_KEY || !EMAIL_FROM || !para) {
    console.warn("E-mail não enviado: configure RESEND_API_KEY, EMAIL_FROM e destinatário.");
    return { ok: false, motivo: "configuracao_ausente" };
  }
  try {
    const resposta = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${RESEND_API_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from: EMAIL_FROM, to: [para], subject: assunto, text: texto })
    });
    const dados = await resposta.json().catch(() => ({}));
    if (!resposta.ok) {
      const resultado = { ok: false, motivo: dados.message || dados.name || `http_${resposta.status}` };
      console.error("Resend recusou o e-mail:", resposta.status, resultado.motivo);
      await registrarEmailLog({ para, assunto, tipo, ...resultado });
      return resultado;
    }
    const resultado = { ok: true, id: dados.id || null };
    console.log("E-mail enviado pelo Resend:", dados.id || "sem ID");
    await registrarEmailLog({ para, assunto, ...resultado });
    return resultado;
  } catch (erro) {
    console.error("Falha ao enviar e-mail pelo Resend:", erro.message);
    const resultado = { ok: false, motivo: erro.message };
    await registrarEmailLog({ para, assunto, ...resultado });
    return resultado;
  }
}
const SAQUE_MINIMO_CENTAVOS = parseInt(process.env.SAQUE_MINIMO_CENTAVOS || "2000", 10); // R$ 20,00
const VALOR_PLAY_CENTAVOS = 0.5; // R$ 0,005 por play válido = R$ 5,00 a cada 1.000 plays
const SEGUNDOS_MINIMOS_PLAY = 30;
const MAX_ARQUIVO_BYTES = 75 * 1024 * 1024; // teto técnico por arquivo
const MAX_REQUISICAO_UPLOAD_BYTES = 95 * 1024 * 1024;
const LIMITES_ARQUIVO_PLATAFORMA = {
  navegador: 45 * 1024 * 1024,
  windows: 70 * 1024 * 1024,
  android: 65 * 1024 * 1024,
  linux: 75 * 1024 * 1024,
};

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
    // Timeouts para o banco fora do ar não travar a loja para sempre.
    // A publicação de jogo grande relaxa o statement_timeout só na
    // transação dela (SET LOCAL), para upload não quebrar.
    connectionTimeoutMillis: parseInt(process.env.DB_CONNECTION_TIMEOUT_MS || "10000", 10) || 10000,
    query_timeout: parseInt(process.env.DB_QUERY_TIMEOUT_MS || "60000", 10) || 60000,
    statement_timeout: parseInt(process.env.DB_STATEMENT_TIMEOUT_MS || "60000", 10) || 60000,
    idleTimeoutMillis: 30000,
    keepAlive: true,
  });
  pool.on("error", (erro) => console.error("Erro no banco (conexão perdida):", erro.message));
}
const migracaoFormatos = pool
  ? pool.query("ALTER TABLE versoes_jogo DROP CONSTRAINT IF EXISTS versoes_jogo_tipo_arquivo_check")
      .then(() => pool.query("ALTER TABLE versoes_jogo ADD CONSTRAINT versoes_jogo_tipo_arquivo_check CHECK (tipo_arquivo IN ('html','zip','windows','android','linux'))"))
      .catch((erro) => { console.error("Falha ao habilitar formatos executáveis; servidor continuará em manutenção:", erro.message); })
  : Promise.resolve();
const migracaoUploads = pool
  ? pool.query("ALTER TABLE versoes_jogo ADD COLUMN IF NOT EXISTS arquivo_url TEXT")
      .then(() => pool.query("CREATE TABLE IF NOT EXISTS uploads_jogos (upload_id TEXT PRIMARY KEY, estudio_id INTEGER NOT NULL REFERENCES estudios(id) ON DELETE CASCADE, plataforma TEXT NOT NULL CHECK (plataforma IN ('windows','android','linux')), nome_arquivo TEXT NOT NULL, arquivo_url TEXT NOT NULL, arquivo_path TEXT NOT NULL, tamanho_bytes BIGINT NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'pronto' CHECK (status IN ('pronto','consumido')), criado_em TIMESTAMPTZ NOT NULL DEFAULT now(), consumido_em TIMESTAMPTZ)"))
      .then(() => pool.query("CREATE INDEX IF NOT EXISTS idx_uploads_jogos_estudio ON uploads_jogos (estudio_id, criado_em DESC)"))
      .catch((erro) => { console.error("Falha na migração dos uploads grandes; servidor continuará em manutenção:", erro.message); })
  : Promise.resolve();
const migracaoEmails = pool
  ? pool.query(`CREATE TABLE IF NOT EXISTS email_logs (
      id BIGSERIAL PRIMARY KEY,
      tipo TEXT NOT NULL,
      destinatario TEXT NOT NULL,
      assunto TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('enviado','falhou')),
      provider_id TEXT,
      erro TEXT,
      criado_em TIMESTAMPTZ NOT NULL DEFAULT now()
    )`).then(() => pool.query("CREATE INDEX IF NOT EXISTS idx_email_logs_criado ON email_logs (criado_em DESC)"))
    .catch((erro) => { console.error("Falha na migração do histórico de e-mails; servidor continuará em manutenção:", erro.message); })
  : Promise.resolve();
// Migração automática e idempotente (1.2.0): atualização de jogo
// aprovado vira versão PENDENTE sem derrubar a publicada.
// - versoes_jogo.status: 'publicada' (existentes), 'pendente', 'recusada'
// - jogos.pendente_dados: metadados da atualização aguardando revisão
// - jogos.tem_pendente / pendente_motivo
// Também garante galeria_urls/trailer_url/arquivos_jogo (antes só na
// migration manual) e a tabela de idempotência das curtidas.
const migracaoVersoesPendentes = pool
  ? (async () => {
      const passos = [
        "ALTER TABLE jogos ADD COLUMN IF NOT EXISTS galeria_urls TEXT[] NOT NULL DEFAULT '{}'",
        "ALTER TABLE jogos ADD COLUMN IF NOT EXISTS trailer_url TEXT",
        "CREATE TABLE IF NOT EXISTS arquivos_jogo (id SERIAL PRIMARY KEY, jogo_id INTEGER NOT NULL REFERENCES jogos(id) ON DELETE CASCADE, plataforma TEXT NOT NULL CHECK (plataforma IN ('Windows','Linux','Android')), nome_arquivo TEXT NOT NULL, tamanho_bytes BIGINT NOT NULL DEFAULT 0, tipo_mime TEXT NOT NULL DEFAULT 'application/octet-stream', conteudo BYTEA NOT NULL, numero_versao INTEGER NOT NULL DEFAULT 1, ativo BOOLEAN NOT NULL DEFAULT TRUE, criado_em TIMESTAMPTZ NOT NULL DEFAULT now())",
        "ALTER TABLE versoes_jogo ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'publicada'",
        "DO $$ BEGIN ALTER TABLE versoes_jogo ADD CONSTRAINT versoes_jogo_status_check CHECK (status IN ('publicada','pendente','recusada')); EXCEPTION WHEN duplicate_object THEN NULL; END $$",
        "ALTER TABLE jogos ADD COLUMN IF NOT EXISTS pendente_dados JSONB",
        "ALTER TABLE jogos ADD COLUMN IF NOT EXISTS tem_pendente BOOLEAN NOT NULL DEFAULT FALSE",
        "ALTER TABLE jogos ADD COLUMN IF NOT EXISTS pendente_motivo TEXT",
        "CREATE INDEX IF NOT EXISTS idx_versoes_jogo_status ON versoes_jogo (jogo_id, status, numero DESC)",
        "CREATE TABLE IF NOT EXISTS curtidas_idempotencia (jogo_id INTEGER NOT NULL REFERENCES jogos(id) ON DELETE CASCADE, aparelho TEXT NOT NULL, idempotency_key TEXT NOT NULL, curtido BOOLEAN NOT NULL, total_curtidas INTEGER NOT NULL DEFAULT 0, criado_em TIMESTAMPTZ NOT NULL DEFAULT now(), PRIMARY KEY (jogo_id, aparelho, idempotency_key))",
        // Jogos antigos ainda não aprovados: a versão mais recente é a
        // que está esperando revisão, não uma publicada.
        "UPDATE versoes_jogo v SET status = 'pendente' FROM jogos j WHERE v.jogo_id = j.id AND j.revisao_status <> 'aprovado' AND v.status = 'publicada' AND v.numero = (SELECT MAX(v2.numero) FROM versoes_jogo v2 WHERE v2.jogo_id = j.id) AND NOT EXISTS (SELECT 1 FROM versoes_jogo v3 WHERE v3.jogo_id = j.id AND v3.status = 'pendente')",
        "UPDATE jogos j SET tem_pendente = TRUE WHERE j.tem_pendente = FALSE AND EXISTS (SELECT 1 FROM versoes_jogo v WHERE v.jogo_id = j.id AND v.status = 'pendente')",
      ];
      for (const sql of passos) await pool.query(sql);
    })().catch((erro) => { console.error("Falha na migração de versões pendentes; servidor continuará em manutenção:", erro.message); })
  : Promise.resolve();
async function registrarEmailLog(dados) {
  if (!pool) return;
  try {
    await migracaoEmails;
    await pool.query(
      "INSERT INTO email_logs (tipo,destinatario,assunto,status,provider_id,erro) VALUES ($1,$2,$3,$4,$5,$6)",
      [dados.tipo || "automatico", dados.para, dados.assunto, dados.ok ? "enviado" : "falhou", dados.id || null, dados.motivo || null]
    );
  } catch (erro) { console.error("Não foi possível registrar o histórico de e-mail:", erro.message); }
}
function bancoOuErro(res) {
  if (!pool) {
    res.status(503).json({ erro: "Banco de dados não configurado. Coloque DATABASE_URL nas variáveis do Render." });
    return null;
  }
  return pool;
}

// ------------------------------------------------------------
// WX Database (opcional, desligado por padrão).
// O Postgres/Neon continua sendo a fonte oficial da loja; nada aqui
// bloqueia o fluxo principal se o Database cair ou não estiver
// configurado. Rotas usadas são só as documentadas em docs/API.md
// do WX Database: GET /api/health e GET /api/v1/store/vitrine.
// NÃO existe na API documentada uma rota de ingestão/espelho de
// eventos (game.approved etc. são eventos que o Database emite por
// webhook quando o jogo muda LÁ dentro). Por isso o espelho de
// eventos fica como contrato pendente, registrado em log, sem
// inventar endpoint nem fingir que espelhou.
// ------------------------------------------------------------
function wxDatabaseConfigurado() {
  if (!WX_DATABASE_URL) return false;
  try {
    const u = new URL(WX_DATABASE_URL);
    return u.protocol === "https:" || (u.protocol === "http:" && ["localhost", "127.0.0.1"].includes(u.hostname));
  } catch { return false; }
}
async function wxDatabaseFetch(caminho) {
  // 2 tentativas no total, backoff curto, timeout por tentativa.
  let ultimoErro = null;
  for (let tentativa = 1; tentativa <= 2; tentativa++) {
    const controle = new AbortController();
    const relogio = setTimeout(() => controle.abort(), WX_DATABASE_TIMEOUT_MS);
    try {
      const headers = { Accept: "application/json" };
      if (WX_DATABASE_API_KEY) headers.Authorization = `Bearer ${WX_DATABASE_API_KEY}`;
      const resposta = await fetch(WX_DATABASE_URL + caminho, { headers, signal: controle.signal });
      if (resposta.status >= 500 && tentativa < 2) { ultimoErro = new Error(`http_${resposta.status}`); }
      else return resposta;
    } catch (erro) {
      ultimoErro = erro;
      if (tentativa >= 2) throw erro;
    } finally { clearTimeout(relogio); }
    await new Promise((resolve) => setTimeout(resolve, 300 * tentativa));
  }
  throw ultimoErro || new Error("wx_database_indisponivel");
}
function espelharEventoWxDatabase(tipo, dados) {
  // Nunca bloqueia nem quebra o fluxo principal.
  try {
    if (!wxDatabaseConfigurado()) return { espelhado: false, motivo: "nao_configurado" };
    console.warn(`[wx-database] Evento ${tipo} do jogo ${dados && dados.jogo_id} NÃO espelhado: contrato de espelho pendente (a API documentada não tem rota de ingestão de eventos). A loja segue normal no Postgres.`);
    return { espelhado: false, motivo: "contrato_pendente" };
  } catch (erro) {
    console.error("[wx-database] Falha ao registrar evento (loja segue normal):", erro.message);
    return { espelhado: false, motivo: "erro" };
  }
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
  if (!/^\d+$/.test(estudioId) || !/^\d+$/.test(expira)) return null;
  const esperada = Buffer.from(assinar(`${estudioId}.${expira}`), "utf8");
  const recebida = Buffer.from(String(assinatura), "utf8");
  if (esperada.length !== recebida.length || !crypto.timingSafeEqual(esperada, recebida)) return null; // assinatura falsa
  if (Date.now() > Number(expira)) return null; // vencido
  return { estudioId: Number(estudioId) };
}
function cookieSessao(valor, maxAgeSegundos) {
  const seguro = COOKIE_SEGURO ? "; Secure" : "";
  return `wxstore_sessao=${encodeURIComponent(valor)}; HttpOnly; Path=/; Max-Age=${maxAgeSegundos}; SameSite=Lax${seguro}`;
}
// Cookie de login: SÓ fica guardado no telefone se a pessoa aceitou
// os cookies. Sem aceitar, o cookie é só da visita (sem prazo):
// quando fechar o navegador, o login some e precisa entrar de novo.
// A página também apaga o login ao abrir, quando os cookies estão recusados.
function cookieLogin(estudioId, aceitouCookies) {
  const valor = criarCookieSessao(estudioId);
  if (aceitouCookies) return cookieSessao(valor, 90 * 24 * 60 * 60); // 90 dias guardado
  const seguro = COOKIE_SEGURO ? "; Secure" : "";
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
  // req.ip já considera o proxy do Render (trust proxy = 1) e não
  // aceita x-forwarded-for forjado direto pelo cliente.
  const ip = String(req.ip || req.socket.remoteAddress || "");
  return crypto.createHash("sha256").update(ip).digest("hex").slice(0, 32);
}

// Limite de taxa simples em memória, por chave (IP ou IP+aparelho).
// Retorna true quando passou do limite nesta janela.
const baldesTaxa = new Map(); // chave -> [horários]
function passouDoLimite(chave, maximo, janelaMs) {
  const agora = Date.now();
  const lista = (baldesTaxa.get(chave) || []).filter((t) => agora - t < janelaMs);
  lista.push(agora);
  baldesTaxa.set(chave, lista);
  if (baldesTaxa.size > 10000) {
    for (const [k, v] of baldesTaxa) if (!v.length || agora - v[v.length - 1] >= janelaMs) baldesTaxa.delete(k);
  }
  return lista.length > maximo;
}
function ipDoPedido(req) { return String(req.ip || req.socket.remoteAddress || "sem-ip"); }

// Valida :id numérico das rotas. Retorna o número ou null (já respondeu 400).
function idDaRota(req, res, textoPuro) {
  const bruto = String(req.params.id || "");
  if (!/^\d{1,10}$/.test(bruto) || Number(bruto) <= 0) {
    if (textoPuro) res.status(400).send("Identificador inválido.");
    else res.status(400).json({ erro: "Identificador inválido." });
    return null;
  }
  return Number(bruto);
}

// Cabeçalhos do jogo de terceiro: mesmo em navegação direta (fora do
// iframe), o HTML roda em origem opaca, sem acesso aos cookies da loja.
function cabecalhosJogoTerceiro(res) {
  res.setHeader("Content-Security-Policy", "sandbox allow-scripts allow-forms allow-pointer-lock");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");
}

// ------------------------------------------------------------
// Jogo duplicado: a mesma pessoa publicou o mesmo jogo mais de
// uma vez e cada envio virou uma linha na tabela jogos. Nas
// listas que jogador ou estúdio vê, mostramos UMA só unidade por
// jogo (não apagamos nada do banco; só agrupamos na hora de listar).
// Grupo = mesmo estúdio + mesmo nome normalizado (minúsculo, sem
// espaços no começo/fim e sem espaços duplos no meio). Os plays e
// as curtidas do grupo são somados na unidade mostrada.
// Escolha da unidade: de preferência a aprovada (revisao_status =
// 'aprovado' e status = 'no_ar'). Na vitrine, o desempate é por
// mais plays, depois a mais recente. No painel do estúdio, se não
// houver aprovada, fica a em revisão mais recente (para a dona ver
// que o jogo está esperando revisão, e não sumir da lista).
// A lista de revisão da dona (/api/painel/revisao) NÃO usa isso:
// lá cada envio aparece separado, para aprovar/recusar um por um.
// ------------------------------------------------------------
function normalizarNomeJogo(nome) {
  return String(nome || "").toLowerCase().trim().replace(/\s+/g, " ");
}
function agruparJogosDuplicados(linhas, modo) {
  const grupos = new Map(); // chave "estudio_id::nome normalizado" -> linhas
  for (const linha of linhas) {
    const chave = `${linha.estudio_id}::${normalizarNomeJogo(linha.nome)}`;
    if (!grupos.has(chave)) grupos.set(chave, []);
    grupos.get(chave).push(linha);
  }
  const unidades = [];
  for (const grupo of grupos.values()) {
    let totalPlays = 0;
    let totalCurtidas = 0;
    for (const l of grupo) {
      totalPlays += Number(l.plays) || 0;
      totalCurtidas += Number(l.curtidas) || 0;
    }
    // Prioridade da unidade: aprovada primeiro; depois em revisão;
    // por último o resto (recusado, fora do ar). Na vitrine todas
    // as linhas já são aprovadas, então a prioridade é igual para todas.
    const prioridade = (l) => {
      if (modo === "vitrine") return 0;
      if (l.revisao_status === "aprovado" && l.status === "no_ar") return 0;
      if (l.revisao_status === "em_revisao") return 1;
      return 2;
    };
    const maisRecentePrimeiro = (a, b) => new Date(b.criado_em) - new Date(a.criado_em);
    const ordenado = [...grupo].sort((a, b) => {
      const pa = prioridade(a), pb = prioridade(b);
      if (pa !== pb) return pa - pb;
      // No painel do estúdio, entre as em revisão (ou recusadas) vale
      // a mais recente; na vitrine, entre as aprovadas vale mais plays.
      if (modo === "estudio" && pa !== 0) return maisRecentePrimeiro(a, b);
      const playsA = Number(a.plays) || 0, playsB = Number(b.plays) || 0;
      if (playsB !== playsA) return playsB - playsA;
      return maisRecentePrimeiro(a, b);
    });
    const escolhida = { ...ordenado[0], plays: totalPlays, curtidas: totalCurtidas };
    unidades.push(escolhida);
  }
  unidades.sort((a, b) => new Date(b.criado_em) - new Date(a.criado_em));
  return unidades;
}

// Extrai o index.html de dentro de um .zip guardado no banco.
// Procura primeiro na raiz do zip; se não estiver na raiz, procura
// em qualquer subpasta (primeiro index.html encontrado). Devolve o
// texto do HTML, ou null se o .zip não tiver index.html nenhum.
// Se o .zip estiver inválido ou corrompido, joga erro (quem chama
// responde 500 em português simples).
const MAX_INDEX_HTML_BYTES = 50 * 1024 * 1024; // teto do index.html descompactado (zip bomb)
function extrairIndexDoZip(bufferZip) {
  const zip = new AdmZip(bufferZip);
  const entradas = zip.getEntries();
  if (entradas.length > 2000) {
    const erro = new Error("zip_com_arquivos_demais"); erro.code = "ZIP_MUITO_GRANDE"; throw erro;
  }
  let entrada = entradas.find((e) => !e.isDirectory && e.entryName === "index.html");
  if (!entrada) {
    entrada = entradas.find((e) => !e.isDirectory && /(^|\/)index\.html$/i.test(e.entryName));
  }
  if (!entrada) return null;
  const tamanhoDeclarado = entrada.header && Number(entrada.header.size);
  if (Number.isFinite(tamanhoDeclarado) && tamanhoDeclarado > MAX_INDEX_HTML_BYTES) {
    const erro = new Error("index_html_muito_grande"); erro.code = "ZIP_MUITO_GRANDE"; throw erro;
  }
  const html = zip.readAsText(entrada);
  if (Buffer.byteLength(html, "utf8") > MAX_INDEX_HTML_BYTES) {
    const erro = new Error("index_html_muito_grande"); erro.code = "ZIP_MUITO_GRANDE"; throw erro;
  }
  return html;
}

// Uploads: limites por plataforma e proteção para não acumular vários arquivos grandes na RAM.
const MAX_IMAGEM_BYTES = 2 * 1024 * 1024; // 2 MB
let uploadEmAndamento = false;
function protegerUpload(req, res, next) {
  const tamanhoDeclarado = Number(req.headers["content-length"] || 0);
  if (tamanhoDeclarado > MAX_REQUISICAO_UPLOAD_BYTES) {
    return res.status(413).json({ erro: "O envio completo passa do limite de 95 MB. Reduza o arquivo ou as imagens extras." });
  }
  if (uploadEmAndamento) {
    return res.status(429).json({ erro: "Já existe outro envio em andamento. Aguarde um pouco e tente novamente." });
  }
  uploadEmAndamento = true;
  let liberado = false;
  const liberar = () => {
    if (liberado) return;
    liberado = true;
    uploadEmAndamento = false;
  };
  res.once("finish", liberar);
  res.once("close", liberar);
  req.once("aborted", liberar);
  next();
}
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_ARQUIVO_BYTES, files: 8, fields: 40, parts: 48, fieldSize: 64 * 1024 },
  fileFilter: (req, arquivo, cb) => {
    const nome = (arquivo.originalname || "").toLowerCase();
    if (arquivo.fieldname === "icone" || arquivo.fieldname === "banner" || arquivo.fieldname === "galeria") {
      const okExt = nome.endsWith(".png") || nome.endsWith(".jpg") || nome.endsWith(".jpeg") || nome.endsWith(".gif") || nome.endsWith(".webp") || nome.endsWith(".svg");
      const okGaleria = nome.endsWith(".png") || nome.endsWith(".jpg") || nome.endsWith(".jpeg") || nome.endsWith(".webp");
      if ((arquivo.mimetype || "").startsWith("image/") && (arquivo.fieldname === "galeria" ? okGaleria : okExt)) return cb(null, true);
      return cb(new Error("Envie uma imagem válida. A galeria aceita PNG, JPG ou WebP."));
    }
    const campo = arquivo.fieldname;
    const extensoes = {
      arquivo: [".html", ".zip", ".exe", ".apk", ".appimage", ".deb", ".rpm", ".tar.gz"],
      arquivo_gerenciador: [".html", ".zip", ".exe", ".apk", ".appimage", ".deb", ".rpm", ".tar.gz"]
    };
    const permitidas = extensoes[campo] || [];
    if (permitidas.some(ext => nome.endsWith(ext))) return cb(null, true);
    cb(new Error("Formato de arquivo não permitido para esta plataforma."));
  },
});
const uploadJogo = upload.fields([
  { name: "arquivo", maxCount: 1 },
  { name: "arquivo_gerenciador", maxCount: 1 },
  { name: "icone", maxCount: 1 },
  { name: "banner", maxCount: 1 },
  { name: "galeria", maxCount: 5 },
]);

// Upload direto para o Upstash Blob. Os bytes não passam pelo servidor Render.
let uploadsBlob = null;
let uploadsBlobErro = null;
const uploadsBlobReady = process.env.UPSTASH_BLOB_TOKEN ? import("@upstash/blob").then(({ BlobError, uploadHandler }) => {
  const extensoes = { windows: [".exe"], android: [".apk"], linux: [".appimage", ".deb", ".rpm", ".tar.gz", ".zip"] };
  const rotas = {};
  for (const plataforma of Object.keys(extensoes)) {
    rotas[plataforma] = {
      onBeforeUpload: ({ ctx, file }) => {
        const nome = String(file.name || "").replace(/[\/\\\r\n]/g, "_").slice(0, 180);
        if (!extensoes[plataforma].some(ext => nome.toLowerCase().endsWith(ext))) throw new BlobError("invalid_input", { message: "Formato inválido para a plataforma." });
        if (!Number.isFinite(Number(file.size)) || Number(file.size) <= 0 || Number(file.size) > 500 * 1024 * 1024) throw new BlobError("too_large", { message: "O arquivo deve ter até 500 MB." });
        return { path: "jogos/" + ctx.id + "/" + crypto.randomUUID() + "-" + nome, metadata: { plataforma, nome_arquivo: nome } };
      },
      onUploadComplete: async ({ ctx, uploadId, metadata, path: blobPath, url, file }) => {
        await migracaoUploads;
        await pool.query("INSERT INTO uploads_jogos (upload_id, estudio_id, plataforma, nome_arquivo, arquivo_url, arquivo_path, tamanho_bytes, status) VALUES ($1,$2,$3,$4,$5,$6,$7,'pronto') ON CONFLICT (upload_id) DO UPDATE SET arquivo_url=EXCLUDED.arquivo_url, arquivo_path=EXCLUDED.arquivo_path, tamanho_bytes=EXCLUDED.tamanho_bytes, status='pronto'", [uploadId, ctx.id, metadata.plataforma, metadata.nome_arquivo, url, blobPath, Number(file.size) || 0]);
        return { uploadId };
      }
    };
  }
  uploadsBlob = uploadHandler({
    constraints: { maxSize: "500mb" }, multipart: true,
    context: async request => {
      const estudio = await estudioDaSessao({ headers: { cookie: request.headers.get("cookie") || "" } });
      if (!estudio || !estudio.aceito_termos) throw new BlobError("unauthorized");
      return { id: estudio.id };
    },
    routes: rotas
  });
}).catch(erro => { uploadsBlobErro = erro; console.error("Falha ao iniciar upload Blob:", erro.message); }) : Promise.resolve();

// Esta rota vem ANTES dos body parsers para preservar o fluxo de upload do SDK.
app.all("/api/upload", async (req, res) => {
  try {
    await uploadsBlobReady;
    if (!uploadsBlob) return res.status(503).json({ erro: "Armazenamento de arquivos grandes indisponível." });
    const headers = new Headers();
    for (const [nome, valor] of Object.entries(req.headers)) { if (Array.isArray(valor)) valor.forEach(v => headers.append(nome, v)); else if (valor !== undefined) headers.set(nome, String(valor)); }
    const init = { method: req.method, headers };
    if (req.method !== "GET" && req.method !== "HEAD") { init.body = Readable.toWeb(req); init.duplex = "half"; }
    const request = new Request(new URL(req.originalUrl, req.protocol + "://" + req.get("host")), init);
    const handler = uploadsBlob[req.method];
    if (!handler) return res.status(405).end();
    const resposta = await handler(request);
    res.status(resposta.status); resposta.headers.forEach((v, k) => res.setHeader(k, v));
    return res.end(Buffer.from(await resposta.arrayBuffer()));
  } catch (erro) { console.error("Erro na rota de upload Blob:", erro.message); if (!res.headersSent) return res.status(500).json({ erro: "Não foi possível iniciar o envio." }); res.end(); }
});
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

// Saúde da integração opcional com o WX Database. Público e sem
// segredo: só diz se está configurado, ok, versão e latência.
// Desligado (sem WX_DATABASE_URL) responde 200 com configurado:false,
// para não alarmar monitoramento por uma integração opcional.
app.get("/saude/wx-database", async (req, res) => {
  if (!wxDatabaseConfigurado()) {
    return res.json({ ok: false, configurado: false, servico: "wx-database", estado: "nao_configurado", mensagem: "Integração opcional desligada. A loja segue no Postgres." });
  }
  const inicio = Date.now();
  try {
    const saudeResp = await wxDatabaseFetch("/api/health");
    const saude = await saudeResp.json().catch(() => ({}));
    let vitrineJogos = null;
    try {
      const vitrineResp = await wxDatabaseFetch("/api/v1/store/vitrine");
      if (vitrineResp.ok) {
        const vitrine = await vitrineResp.json().catch(() => null);
        const lista = Array.isArray(vitrine) ? vitrine : (vitrine && (vitrine.jogos || vitrine.games || vitrine.records || vitrine.items));
        if (Array.isArray(lista)) vitrineJogos = lista.length;
        else if (vitrine && Number.isFinite(Number(vitrine.total))) vitrineJogos = Number(vitrine.total);
      }
    } catch { /* vitrine é leitura auxiliar; saúde manda no ok */ }
    const ok = saudeResp.ok;
    return res.status(ok ? 200 : 503).json({
      ok, configurado: true, servico: "wx-database", estado: ok ? "ok" : "erro",
      versao: saude.version || saude.versao || null,
      latencia_ms: Date.now() - inicio, vitrine_jogos: vitrineJogos,
    });
  } catch (erro) {
    console.error("[wx-database] Saúde falhou (loja segue normal):", erro.message);
    return res.status(503).json({ ok: false, configurado: true, servico: "wx-database", estado: "indisponivel", latencia_ms: Date.now() - inicio });
  }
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

// Sitemap público: páginas institucionais e jogos aprovados que estão no ar.
app.get("/sitemap.xml", async (req, res) => {
  const base = "https://wxstore.online";
  const paginas = ["/", "/sobre", "/contato", "/privacidade", "/cookies", "/termos"];
  try {
    if (pool) {
      const r = await pool.query(
        "SELECT id FROM jogos WHERE status = 'no_ar' AND revisao_status = 'aprovado' ORDER BY criado_em DESC"
      );
      for (const jogo of r.rows) paginas.push("/jogo?jogo=" + encodeURIComponent(jogo.id));
    }
  } catch (erro) {
    console.error("Não foi possível incluir jogos no sitemap:", erro.message);
  }
  const urls = paginas.map(p => "<url><loc>" + base + p + "</loc></url>").join("");
  res.status(200).type("application/xml").send(
    '<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' + urls + "</urlset>"
  );
});
// Painel do desenvolvedor: /console abre a loja direto no estúdio.
app.get("/console", (req, res) => res.sendFile(path.join(__dirname, "public", "index.html")));
// Revisão de jogos: /revisao abre a loja direto no painel da dona,
// na lista de jogos em revisão (se não for a dona logada, mostra
// o login do estúdio normalmente).
app.get("/revisao", (req, res) => res.sendFile(path.join(__dirname, "public", "index.html")));
// ads.txt do Google AdSense: o arquivo public/ads.txt tem um ID de
// EXEMPLO (pub-0000000000000000), não o ID real. Troque pelo ID de
// editor de verdade depois que criar a conta no AdSense; sem o ID
// real, o ads.txt não vale para aprovar anúncios.
app.get("/ads.txt", (req, res) => res.sendFile(path.join(__dirname, "public", "ads.txt")));

// ------------------------------------------------------------
// API — JOGOS (público: qualquer visitante)
// ------------------------------------------------------------
// Listar jogos no ar. ?categoria= filtra. ?busca= procura no nome.
// REVISÃO: só aparece aqui jogo aprovado pela dona. Jogo em revisão
// ou recusado não aparece na vitrine para ninguém.
const cacheListasJogos = new Map();
const cacheJogosHtml = new Map();
// Invalida os caches em toda mutação relevante. Por padrão mantém a
// última vitrine como reserva (stale) para servir se o banco cair;
// apagarStale=true quando o jogo saiu do ar/foi apagado/recusado,
// para a reserva não ressuscitar jogo que não deve aparecer.
function invalidarCachesJogos(id, apagarStale) {
  if (apagarStale) cacheListasJogos.clear();
  else for (const entrada of cacheListasJogos.values()) entrada.expira = 0;
  if (id !== undefined && id !== null) cacheJogosHtml.delete(String(id));
  else cacheJogosHtml.clear();
}

app.get("/api/jogos", async (req, res) => {
  const chaveCache = JSON.stringify({ categoria: req.query.categoria || "", busca: req.query.busca || "" });
  const cache = cacheListasJogos.get(chaveCache);
  if (cache && cache.expira > Date.now()) {
    res.setHeader("Cache-Control", "public, max-age=60, stale-while-revalidate=120");
    return res.json(cache.dados);
  }
  if (!pool) {
    if (cache) {
      res.setHeader("X-WX-Vitrine", "stale");
      res.setHeader("Cache-Control", "no-cache");
      return res.json({ ...cache.dados, stale: true, aviso: "Mostrando a última vitrine guardada; o banco está temporariamente indisponível." });
    }
    return res.status(503).json({ erro: "A vitrine está temporariamente indisponível. Tente de novo em instantes." });
  }
  const db = pool;
  try {
    await migracaoVersoesPendentes;
    const { categoria, busca } = req.query;
    const condicoes = ["j.status = 'no_ar'", "j.revisao_status = 'aprovado'"];
    const valores = [];
    if (categoria) { valores.push(categoria); condicoes.push(`j.categoria = $${valores.length}`); }
    if (busca) { valores.push(`%${busca}%`); condicoes.push(`j.nome ILIKE $${valores.length}`); }

    const r = await db.query(
      `SELECT j.id, j.estudio_id, j.nome, j.descricao, j.categoria, j.como_jogar, j.idade_recomendada, j.controle, j.icone_url, j.banner_url,
              ARRAY_REMOVE(ARRAY[
                CASE WHEN EXISTS (SELECT 1 FROM versoes_jogo vv WHERE vv.jogo_id=j.id AND vv.status = 'publicada' AND vv.tipo_arquivo IN ('html','zip')) THEN 'Navegador' END,
                CASE WHEN EXISTS (SELECT 1 FROM versoes_jogo vv WHERE vv.jogo_id=j.id AND vv.status = 'publicada' AND vv.tipo_arquivo='windows') THEN 'Windows' END,
                CASE WHEN EXISTS (SELECT 1 FROM versoes_jogo vv WHERE vv.jogo_id=j.id AND vv.status = 'publicada' AND vv.tipo_arquivo='android') THEN 'Android' END,
                CASE WHEN EXISTS (SELECT 1 FROM versoes_jogo vv WHERE vv.jogo_id=j.id AND vv.status = 'publicada' AND vv.tipo_arquivo='linux') THEN 'Linux' END
              ], NULL) AS plataformas,
              j.criado_em, e.nome AS estudio,
              (SELECT COUNT(*) FROM curtidas c WHERE c.jogo_id = j.id) AS curtidas,
              (SELECT COUNT(*) FROM plays p WHERE p.jogo_id = j.id AND p.valido) AS plays
       FROM jogos j JOIN estudios e ON e.id = j.estudio_id
       WHERE ${condicoes.join(" AND ")} ORDER BY j.criado_em DESC`,
      valores);
    // Jogo duplicado: mesmo estúdio publicou o mesmo jogo mais de
    // uma vez — a vitrine mostra uma só unidade por jogo, com os
    // plays e as curtidas somados. O banner e o ranking da loja são
    // calculados no navegador a partir desta lista, então já ficam
    // certos também, sem mexer no front.
    const dadosResposta = { jogos: agruparJogosDuplicados(r.rows, "vitrine") };
    cacheListasJogos.set(chaveCache, { dados: dadosResposta, expira: Date.now() + 60 * 1000 });
    if (cacheListasJogos.size > 50) cacheListasJogos.delete(cacheListasJogos.keys().next().value);
    res.setHeader("Cache-Control", "public, max-age=60, stale-while-revalidate=120");
    res.json(dadosResposta);
  } catch (erro) {
    console.error("ERRO AO LISTAR JOGOS:", erro.message);
    const stale = cacheListasJogos.get(chaveCache);
    if (stale) {
      res.setHeader("X-WX-Vitrine", "stale");
      res.setHeader("Cache-Control", "no-cache");
      return res.json({ ...stale.dados, stale: true, aviso: "Mostrando a última vitrine guardada; o banco está temporariamente indisponível." });
    }
    return res.status(503).json({ erro: "A vitrine está temporariamente indisponível. Tente de novo em instantes." });
  }
});

// Ver um jogo (?jogo=id na página, ou /api/jogos/3 aqui).
app.get("/api/jogos/:id", async (req, res) => {
  const id = idDaRota(req, res); if (id === null) return;
  const db = bancoOuErro(res); if (!db) return;
  try {
    await migracaoVersoesPendentes;
    const r = await db.query(
      `SELECT j.id, j.estudio_id, j.nome, j.descricao, j.categoria, j.como_jogar, j.idade_recomendada, j.controle, j.jogadores, j.tem_som, j.funciona_offline, j.versao_jogo, j.icone_url, j.banner_url, j.galeria_urls, j.trailer_url,
              ARRAY_REMOVE(ARRAY[
                CASE WHEN EXISTS (SELECT 1 FROM versoes_jogo vv WHERE vv.jogo_id=j.id AND vv.status = 'publicada' AND vv.tipo_arquivo IN ('html','zip')) THEN 'Navegador' END,
                CASE WHEN EXISTS (SELECT 1 FROM versoes_jogo vv WHERE vv.jogo_id=j.id AND vv.status = 'publicada' AND vv.tipo_arquivo='windows') THEN 'Windows' END,
                CASE WHEN EXISTS (SELECT 1 FROM versoes_jogo vv WHERE vv.jogo_id=j.id AND vv.status = 'publicada' AND vv.tipo_arquivo='android') THEN 'Android' END,
                CASE WHEN EXISTS (SELECT 1 FROM versoes_jogo vv WHERE vv.jogo_id=j.id AND vv.status = 'publicada' AND vv.tipo_arquivo='linux') THEN 'Linux' END
              ], NULL) AS plataformas,
              ARRAY_REMOVE(ARRAY[
                CASE WHEN EXISTS (SELECT 1 FROM versoes_jogo vv WHERE vv.jogo_id=j.id AND vv.status = 'pendente' AND vv.tipo_arquivo IN ('html','zip')) THEN 'Navegador' END,
                CASE WHEN EXISTS (SELECT 1 FROM versoes_jogo vv WHERE vv.jogo_id=j.id AND vv.status = 'pendente' AND vv.tipo_arquivo='windows') THEN 'Windows' END,
                CASE WHEN EXISTS (SELECT 1 FROM versoes_jogo vv WHERE vv.jogo_id=j.id AND vv.status = 'pendente' AND vv.tipo_arquivo='android') THEN 'Android' END,
                CASE WHEN EXISTS (SELECT 1 FROM versoes_jogo vv WHERE vv.jogo_id=j.id AND vv.status = 'pendente' AND vv.tipo_arquivo='linux') THEN 'Linux' END
              ], NULL) AS plataformas_pendentes,
              j.status, j.revisao_status, j.revisao_motivo, j.revisado_em, j.tem_pendente, j.pendente_motivo, j.criado_em, e.nome AS estudio,
              (SELECT COUNT(*) FROM curtidas c WHERE c.jogo_id = j.id) AS curtidas,
              (SELECT COUNT(*) FROM plays p WHERE p.jogo_id = j.id AND p.valido) AS plays,
              (SELECT numero FROM versoes_jogo v WHERE v.jogo_id = j.id AND v.status = 'publicada' ORDER BY numero DESC LIMIT 1) AS versao_atual,
              (SELECT numero FROM versoes_jogo v WHERE v.jogo_id = j.id AND v.status = 'pendente' ORDER BY numero DESC LIMIT 1) AS versao_pendente
       FROM jogos j JOIN estudios e ON e.id = j.estudio_id WHERE j.id = $1`,
      [id]);
    if (!r.rows[0]) return res.status(404).json({ erro: "Jogo não encontrado." });
    const estudio = await estudioDaSessao(req).catch(() => null);
    const podeVerTudo = Boolean(estudio && (estudio.id === r.rows[0].estudio_id || estudio.email.toLowerCase() === DONA_EMAIL));
    if ((r.rows[0].status !== "no_ar" || r.rows[0].revisao_status !== "aprovado") && !podeVerTudo) {
      // Jogo fora do ar, oculto, em revisão ou recusado: só o próprio
      // estúdio ou a dona vê (o estúdio vê o motivo da recusa, se tiver).
      return res.status(404).json({ erro: "Jogo não encontrado." });
    }
    const jogo = r.rows[0];
    if (podeVerTudo && Array.isArray(jogo.plataformas_pendentes)) {
      // Dona/estúdio enxergam também a plataforma da versão pendente,
      // para conseguir testar jogo ainda não aprovado pelo detalhe.
      jogo.plataformas = [...new Set([...(jogo.plataformas || []), ...jogo.plataformas_pendentes])];
    }
    delete jogo.plataformas_pendentes;
    if (!podeVerTudo) {
      // Visitante vê só a versão publicada: nada de pendência/motivos.
      delete jogo.tem_pendente;
      delete jogo.pendente_motivo;
      delete jogo.versao_pendente;
      jogo.revisao_motivo = null;
    }
    res.json({ jogo });
  } catch (erro) { res.status(500).json({ erro: "Não deu para abrir o jogo." }); }
});

// Jogar: devolve o arquivo da versão atual do jogo. Se o jogo foi
// enviado como .html, devolve o HTML direto. Se foi enviado como
// .zip, extrai o index.html de dentro do .zip e devolve ele direto
// também — sem a dona precisar republicar o jogo. Só jogo no ar e
// aprovado. Exceção: o próprio estúdio e a dona também conseguem
// jogar um jogo em revisão, para testar antes de aprovar. Mais
// ninguém consegue.
app.get("/api/jogos/:id/jogar", async (req, res) => {
  cabecalhosJogoTerceiro(res);
  const id = idDaRota(req, res, true); if (id === null) return;
  const db = bancoOuErro(res); if (!db) return;
  try {
    await migracaoVersoesPendentes;
    const jogo = await db.query("SELECT estudio_id, status, revisao_status, tem_pendente FROM jogos WHERE id = $1", [id]);
    if (!jogo.rows[0]) return res.status(404).send("Jogo não encontrado ou fora do ar.");
    const j = jogo.rows[0];
    const liberado = j.status === "no_ar" && j.revisao_status === "aprovado";
    // Público joga sempre a última versão PUBLICADA. A pendente só com
    // ?pendente=1 e login do próprio estúdio ou da dona (teste/revisão).
    // Jogo ainda não aprovado: só estúdio/dona, e é a pendente que roda.
    const querPendente = req.query.pendente === "1";
    let statusVersao = "publicada";
    if (querPendente || !liberado) {
      const estudio = await estudioDaSessao(req).catch(() => null);
      const podeTestar = estudio && (estudio.id === j.estudio_id || estudio.email.toLowerCase() === DONA_EMAIL);
      if (!podeTestar) return res.status(404).send("Jogo não encontrado ou fora do ar.");
      statusVersao = "pendente";
    }
    const chaveHtml = String(id);
    const htmlEmCache = liberado && statusVersao === "publicada" ? cacheJogosHtml.get(chaveHtml) : null;
    if (htmlEmCache && htmlEmCache.expira > Date.now()) {
      res.setHeader("Cache-Control", "public, max-age=300");
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      return res.send(htmlEmCache.html);
    }
    const r = await db.query(
      `SELECT v.tipo_arquivo, v.nome_arquivo, v.conteudo_html, v.arquivo_zip
       FROM versoes_jogo v WHERE v.jogo_id = $1 AND v.status = $2 ORDER BY v.numero DESC LIMIT 1`,
      [id, statusVersao]);
    if (!r.rows[0]) return res.status(404).send(statusVersao === "pendente" ? "Não há versão pendente deste jogo para testar." : "Jogo não encontrado ou fora do ar.");
    const v = r.rows[0];
    if (["windows","android","linux"].includes(v.tipo_arquivo)) return res.redirect(302, "/api/jogos/" + id + "/baixar" + (statusVersao === "pendente" ? "?pendente=1" : ""));
    if (v.tipo_arquivo === "html") {
      const html = v.conteudo_html || "";
      if (liberado && statusVersao === "publicada" && Buffer.byteLength(html, "utf8") <= 3 * 1024 * 1024) {
        cacheJogosHtml.set(chaveHtml, { html, expira: Date.now() + 10 * 60 * 1000 });
        if (cacheJogosHtml.size > 10) cacheJogosHtml.delete(cacheJogosHtml.keys().next().value);
      }
      res.setHeader("Cache-Control", statusVersao === "publicada" ? "public, max-age=300" : "no-store");
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      return res.send(html);
    }
    // .zip: extrai o index.html de dentro e serve ele direto, igual
    // ao .html. O arquivo_zip vem do Postgres como Buffer (bytea).
    let htmlDoZip = null;
    try {
      htmlDoZip = extrairIndexDoZip(v.arquivo_zip);
    } catch (erro) {
      if (erro.code === "ZIP_MUITO_GRANDE") return res.status(413).send("O jogo é grande demais para abrir no navegador.");
      return res.status(500).send("Não deu para abrir o jogo. O arquivo .zip parece estar estragado.");
    }
    if (htmlDoZip === null) {
      return res.status(404).send("Esse jogo não tem um arquivo index.html dentro do .zip.");
    }
    if (liberado && statusVersao === "publicada" && Buffer.byteLength(htmlDoZip, "utf8") <= 3 * 1024 * 1024) {
      cacheJogosHtml.set(chaveHtml, { html: htmlDoZip, expira: Date.now() + 10 * 60 * 1000 });
      if (cacheJogosHtml.size > 10) cacheJogosHtml.delete(cacheJogosHtml.keys().next().value);
    }
    res.setHeader("Cache-Control", statusVersao === "publicada" ? "public, max-age=300" : "no-store");
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    return res.send(htmlDoZip);
  } catch (erro) { if (!res.headersSent) return res.status(500).send("Não deu para abrir o jogo."); }
});


// Download de executáveis: só disponibiliza jogos aprovados na vitrine.
app.get("/api/jogos/:id/baixar", async (req, res) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");
  const id = idDaRota(req, res, true); if (id === null) return;
  const db = bancoOuErro(res); if (!db) return;
  try {
    await migracaoVersoesPendentes;
    const jr = await db.query("SELECT estudio_id,status,revisao_status FROM jogos WHERE id=$1", [id]);
    if (!jr.rows[0]) return res.status(404).send("Jogo não encontrado.");
    const j = jr.rows[0];
    const liberado = j.status === "no_ar" && j.revisao_status === "aprovado";
    let statusVersao = "publicada";
    if (req.query.pendente === "1" || !liberado) {
      const estudio = await estudioDaSessao(req).catch(() => null);
      if (!estudio || (estudio.id !== j.estudio_id && estudio.email.toLowerCase() !== DONA_EMAIL)) return res.status(404).send("Jogo não encontrado.");
      statusVersao = "pendente";
    }
    const r = await db.query("SELECT tipo_arquivo,nome_arquivo,arquivo_zip,arquivo_url FROM versoes_jogo WHERE jogo_id=$1 AND status=$2 ORDER BY numero DESC LIMIT 1", [id, statusVersao]);
    if (!r.rows[0] || !["windows","android","linux"].includes(r.rows[0].tipo_arquivo)) return res.status(400).send("Este jogo não é um executável.");
    const v = r.rows[0], nome = String(v.nome_arquivo || "jogo").replace(/[\\/\r\n"]/g, "_");
    if (v.arquivo_url) return res.redirect(302, v.arquivo_url);
    res.setHeader("Content-Type", "application/octet-stream");
    res.setHeader("Content-Disposition", "attachment; filename=\"" + nome + "\"");
    res.setHeader("Content-Length", String(v.arquivo_zip ? v.arquivo_zip.length : 0));
    return res.send(v.arquivo_zip);
  } catch (erro) { if (!res.headersSent) return res.status(500).send("Não foi possível baixar o jogo."); }
});

// Curtir (ou tirar a curtida). Precisa do código do aparelho.
app.post("/api/jogos/:id/curtir", async (req, res) => {
  const id = idDaRota(req, res); if (id === null) return;
  if (passouDoLimite(`curtir:${ipDoPedido(req)}`, 60, 60 * 1000)) {
    return res.status(429).json({ erro: "Muitas curtidas seguidas. Espere um pouco." });
  }
  const aparelho = String((req.body && req.body.aparelho) || "").trim().slice(0, 128);
  const chaveIdempotencia = String((req.body && req.body.idempotency_key) || "").trim().slice(0, 128) || null;
  if (!aparelho) return res.status(400).json({ erro: "Falta o código do aparelho." });
  const db = bancoOuErro(res); if (!db) return;
  await migracaoVersoesPendentes;
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    // Trava por jogo+aparelho: toggle atômico, sem corrida select+insert.
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`curtir:${id}:${aparelho}`]);
    const jogo = await client.query("SELECT id FROM jogos WHERE id = $1 AND status = 'no_ar' AND revisao_status = 'aprovado'", [id]);
    if (!jogo.rows[0]) {
      await client.query("ROLLBACK");
      return res.status(404).json({ erro: "Jogo não encontrado ou fora do ar." });
    }
    if (chaveIdempotencia) {
      const repetida = await client.query(
        "SELECT curtido, total_curtidas FROM curtidas_idempotencia WHERE jogo_id = $1 AND aparelho = $2 AND idempotency_key = $3",
        [id, aparelho, chaveIdempotencia]);
      if (repetida.rows[0]) {
        await client.query("COMMIT");
        const total = Number(repetida.rows[0].total_curtidas) || 0;
        return res.json({ curtido: repetida.rows[0].curtido, total_curtidas: total, curtidas: total, idempotente: true });
      }
    }
    const apagada = await client.query("DELETE FROM curtidas WHERE jogo_id = $1 AND aparelho = $2 RETURNING id", [id, aparelho]);
    let curtido = false;
    if (!apagada.rows[0]) {
      const inserida = await client.query(
        "INSERT INTO curtidas (jogo_id, aparelho) VALUES ($1, $2) ON CONFLICT (jogo_id, aparelho) DO NOTHING RETURNING id",
        [id, aparelho]);
      curtido = Boolean(inserida.rows[0]);
    }
    const totalR = await client.query("SELECT COUNT(*) AS total FROM curtidas WHERE jogo_id = $1", [id]);
    const total = Number(totalR.rows[0].total) || 0;
    if (chaveIdempotencia) {
      await client.query(
        "INSERT INTO curtidas_idempotencia (jogo_id, aparelho, idempotency_key, curtido, total_curtidas) VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING",
        [id, aparelho, chaveIdempotencia, curtido, total]);
    }
    await client.query("COMMIT");
    invalidarCachesJogos(id, false);
    espelharEventoWxDatabase("game.likes_changed", { jogo_id: id, total_curtidas: total });
    return res.json({ curtido, total_curtidas: total, curtidas: total });
  } catch (erro) {
    await client.query("ROLLBACK").catch(() => {});
    return res.status(500).json({ erro: "Não deu para curtir agora." });
  } finally { client.release(); }
});

// Registrar play. SÓ VALE se segundos >= 30. O navegador do jogador
// tem que mandar os segundos jogados de verdade (a página da loja faz isso
// sozinha quando a pessoa joga). Anti-fraude: 1 play por aparelho, por
// jogo, por dia; no máximo 20 plays por endereço de internet por hora.
app.post("/api/jogos/:id/play", async (req, res) => {
  const id = idDaRota(req, res); if (id === null) return;
  const db = bancoOuErro(res); if (!db) return;
  const aparelho = String((req.body && req.body.aparelho) || "").trim().slice(0, 128);
  const segundos = Math.max(0, parseInt((req.body && req.body.segundos) || "0", 10) || 0);
  if (!aparelho) return res.status(400).json({ erro: "Falta o código do aparelho." });
  if (muitosPlaysDoMesmoIp(req.ip)) return res.status(429).json({ erro: "Muitos plays seguidos. Espere um pouco." });
  const ipHash = hashIp(req);
  try {
    const jogo = await db.query("SELECT id, estudio_id FROM jogos WHERE id = $1 AND status = 'no_ar' AND revisao_status = 'aprovado'", [id]);
    if (!jogo.rows[0]) return res.status(404).json({ erro: "Jogo não encontrado ou fora do ar." });
    // Guarda o play e a comissão numa operação só (CTE): ou os dois
    // entram, ou nenhum. Se o mesmo aparelho já jogou esse jogo hoje,
    // o banco barra (UNIQUE) e a gente só avisa que já contou.
    const valido = segundos >= SEGUNDOS_MINIMOS_PLAY;
    const r = await db.query(
      `WITH novo_play AS (
         INSERT INTO plays (jogo_id, aparelho, segundos, valido, ip_hash)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (jogo_id, aparelho, dia) DO NOTHING RETURNING id, valido
       ), nova_comissao AS (
         INSERT INTO comissao (estudio_id, jogo_id, play_id, valor_centavos, data_liberacao)
         SELECT $6, $1, id, $7, CURRENT_DATE + INTERVAL '7 days' FROM novo_play WHERE valido
         RETURNING id
       )
       SELECT (SELECT id FROM novo_play) AS play_id, (SELECT valido FROM novo_play) AS valido`,
      [id, aparelho, segundos, valido, ipHash, jogo.rows[0].estudio_id, VALOR_PLAY_CENTAVOS]);
    if (!r.rows[0] || !r.rows[0].play_id) return res.json({ contou: false, motivo: "Esse aparelho já contou um play neste jogo hoje." });
    if (!r.rows[0].valido) return res.json({ contou: false, motivo: `Só conta depois de ${SEGUNDOS_MINIMOS_PLAY} segundos de jogo.` });
    invalidarCachesJogos(id, false);
    res.json({ contou: true });
  } catch (erro) { res.status(500).json({ erro: "Não deu para registrar o play." }); }
});

// ------------------------------------------------------------
// API — ESTÚDIO (criar conta, entrar, sair, ver quem sou)
// ------------------------------------------------------------
app.post("/api/estudios", async (req, res) => {
  if (passouDoLimite(`criar-estudio:${ipDoPedido(req)}`, 5, 60 * 60 * 1000)) {
    return res.status(429).json({ erro: "Muitas criações de estúdio seguidas deste endereço. Espere um pouco e tente de novo." });
  }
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
    void enviarEmail({
      para: ADMIN_EMAIL,
      assunto: "Novo estúdio cadastrado na WX Store",
      texto: `Um novo estúdio foi cadastrado e já pode ser consultado no painel da WX Store.\n\nEstúdio: ${r.rows[0].nome}\nE-mail: ${r.rows[0].email}\nID: ${r.rows[0].id}`
    });
    res.status(201).json({ estudio: r.rows[0] });
  } catch (erro) {
    if (erro.code === "23505") return res.status(409).json({ erro: "Esse e-mail já tem um estúdio. Entre com a senha." });
    res.status(500).json({ erro: "Não deu para criar o estúdio." });
  }
});

app.post("/api/estudios/entrar", async (req, res) => {
  if (passouDoLimite(`entrar:${ipDoPedido(req)}`, 10, 15 * 60 * 1000)) {
    return res.status(429).json({ erro: "Muitas tentativas de entrar seguidas. Espere alguns minutos e tente de novo." });
  }
  const db = bancoOuErro(res); if (!db) return;
  // Entrada é com o NOME DO ESTÚDIO ou o E-MAIL + senha, num campo só.
  // Se o valor tem @, é e-mail; se não tem, é nome. O e-mail continua
  // valendo como alternativa (para quem já tem estúdio e lembra do e-mail).
  let nome = String(req.body.nome || "").trim();
  let email = String(req.body.email || "").trim().toLowerCase();
  if (nome.includes("@") && !email) { email = nome.toLowerCase(); nome = ""; }
  const senha = String(req.body.senha || "");
  if (passouDoLimite(`entrar-conta:${ipDoPedido(req)}:${(nome || email).toLowerCase()}`, 10, 15 * 60 * 1000)) {
    return res.status(429).json({ erro: "Muitas tentativas de entrar seguidas. Espere alguns minutos e tente de novo." });
  }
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
    await migracaoVersoesPendentes;
    const r = await db.query(
      `SELECT j.id, j.estudio_id, j.nome, j.descricao, j.categoria, j.como_jogar, j.idade_recomendada,
              j.controle, j.jogadores, j.tem_som, j.funciona_offline, j.versao_jogo, j.icone_url, j.banner_url,
              j.galeria_urls, j.trailer_url, j.status, j.revisao_status, j.revisao_motivo, j.revisado_em,
              j.tem_pendente, j.pendente_motivo, j.criado_em, j.atualizado_em,
              (SELECT COUNT(*) FROM plays p WHERE p.jogo_id = j.id AND p.valido) AS plays,
              (SELECT COUNT(*) FROM curtidas c WHERE c.jogo_id = j.id) AS curtidas
       FROM jogos j WHERE j.estudio_id = $1 ORDER BY j.criado_em DESC`, [req.estudio.id]);
    // Jogo duplicado: o mesmo jogo publicado mais de uma vez aparece
    // uma só vez aqui, com os plays e as curtidas somados. Se houver
    // uma versão aprovada, é ela que aparece; se não houver, aparece
    // a em revisão mais recente. A lista de revisão da dona não muda.
    res.json({ jogos: agruparJogosDuplicados(r.rows, "estudio") });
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
  const valor = parseInt((req.body && req.body.valor_centavos) || "0", 10);
  const chavePix = String((req.body && req.body.chave_pix) || "").trim().slice(0, 200);
  const tipoChave = String((req.body && req.body.tipo_chave_pix) || "outra");
  if (!valor || valor < SAQUE_MINIMO_CENTAVOS) {
    return res.status(400).json({ erro: `O saque mínimo é R$ ${(SAQUE_MINIMO_CENTAVOS / 100).toFixed(2).replace(".", ",")}.` });
  }
  if (!chavePix) return res.status(400).json({ erro: "Digite sua chave Pix." });
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    // Amadureceu? Quem completou 7 dias vira "disponivel" sozinho.
    await client.query("UPDATE comissao SET status = 'disponivel' WHERE estudio_id = $1 AND status = 'amadurecendo' AND data_liberacao <= CURRENT_DATE", [req.estudio.id]);
    // FOR UPDATE trava os lançamentos: dois saques ao mesmo tempo não
    // gastam o mesmo saldo duas vezes.
    const disponiveis = await client.query(
      `SELECT id, valor_centavos FROM comissao
       WHERE estudio_id = $1 AND status = 'disponivel' ORDER BY criado_em ASC FOR UPDATE`,
      [req.estudio.id]);
    const totalDisponivel = disponiveis.rows.reduce((soma, linha) => soma + Number(linha.valor_centavos), 0);
    if (totalDisponivel < valor) {
      await client.query("ROLLBACK");
      return res.status(400).json({ erro: "Seu saldo disponível é menor que esse valor." });
    }
    // Trava o dinheiro: marca como "pago" só os lançamentos usados
    // para cobrir o valor do saque, do mais antigo para o mais novo.
    // O que sobrar continua "disponivel" para sacar depois.
    let soma = 0;
    const idsUsados = [];
    for (const linha of disponiveis.rows) {
      if (soma >= valor) break;
      idsUsados.push(linha.id);
      soma += Number(linha.valor_centavos);
    }
    if (idsUsados.length) {
      await client.query("UPDATE comissao SET status = 'pago' WHERE id = ANY($1::int[]) AND status = 'disponivel'", [idsUsados]);
    }
    const saque = await client.query(
      `INSERT INTO saques (estudio_id, valor_centavos, chave_pix, tipo_chave_pix)
       VALUES ($1, $2, $3, $4) RETURNING id, valor_centavos, status, criado_em`,
      [req.estudio.id, valor, chavePix, ["cpf", "cnpj", "email", "telefone", "aleatoria", "outra"].includes(tipoChave) ? tipoChave : "outra"]);
    await client.query("COMMIT");
    return res.status(201).json({ saque: saque.rows[0], aviso: "Pedido enviado. A dona revisa e paga pelo Pix. Não é automático." });
  } catch (erro) {
    await client.query("ROLLBACK").catch(() => {});
    return res.status(500).json({ erro: "Não deu para pedir o saque." });
  } finally { client.release(); }
});

// ------------------------------------------------------------
// API — PUBLICAR JOGO DE NAVEGADOR
// Cada publicação cria uma NOVA VERSÃO e guarda a antiga.
// ------------------------------------------------------------
app.post("/api/jogos", exigirLogin, protegerUpload, uploadJogo, async (req, res) => {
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
    if (!req.body.jogo_id && descricao.length < 60) return res.status(400).json({ erro: "Escreva uma descrição original com pelo menos 60 caracteres." });
    if (!req.body.jogo_id && comoJogar.length < 20) return res.status(400).json({ erro: "Explique como se joga com pelo menos 20 caracteres." });
    if (String(req.body.declaracao_direito || "") !== "on" && String(req.body.declaracao_direito || "") !== "true") {
      return res.status(400).json({ erro: "Marque a declaração de que o jogo é seu ou que você tem o direito de publicar ele." });
    }
    if (String(req.body.declaracao_conteudo || "") !== "on" && String(req.body.declaracao_conteudo || "") !== "true") {
      return res.status(400).json({ erro: "Marque a declaração de que o jogo não tem conteúdo adulto, violento, ilegal, de ódio ou que engane o jogador." });
    }
    const arquivoJogo = (req.files && req.files.arquivo && req.files.arquivo[0]) || (req.files && req.files.arquivo_gerenciador && req.files.arquivo_gerenciador[0]) || null;
    const uploadId = String(req.body.upload_id || "").trim();
    if (!arquivoJogo && !uploadId) return res.status(400).json({ erro: "Envie o arquivo do jogo para a plataforma escolhida." });
    const plataforma = String(req.body.plataforma || "navegador").toLowerCase();
    const permitidosPorPlataforma = {
      navegador: [[".html","html"],[".zip","zip"]],
      windows: [[".exe","windows"]],
      android: [[".apk","android"]],
      linux: [[".appimage","linux"],[".deb","linux"],[".rpm","linux"],[".tar.gz","linux"],[".zip","linux"]]
    };
    if (!permitidosPorPlataforma[plataforma]) return res.status(400).json({ erro: "Escolha uma plataforma válida." });
    let nomeArquivoJogo = arquivoJogo ? arquivoJogo.originalname : "";
    let tamanhoArquivoJogo = arquivoJogo ? arquivoJogo.size : 0;
    let urlArquivoJogo = null;
    if (uploadId) {
      if (plataforma === "navegador") return res.status(400).json({ erro: "Envios grandes não são usados para navegador." });
      await migracaoUploads;
      const up = await db.query("SELECT plataforma,nome_arquivo,arquivo_url,tamanho_bytes FROM uploads_jogos WHERE upload_id=$1 AND estudio_id=$2 AND status=$3", [uploadId, req.estudio.id, "pronto"]);
      if (!up.rows[0]) return res.status(400).json({ erro: "O envio ainda não foi concluído ou não pertence a este estúdio." });
      if (up.rows[0].plataforma !== plataforma) return res.status(400).json({ erro: "A plataforma do arquivo não corresponde à publicação." });
      nomeArquivoJogo = up.rows[0].nome_arquivo;
      tamanhoArquivoJogo = Number(up.rows[0].tamanho_bytes) || 0;
      urlArquivoJogo = up.rows[0].arquivo_url;
    }
    const tipo = (permitidosPorPlataforma[plataforma].find(([ext]) => String(nomeArquivoJogo).toLowerCase().endsWith(ext)) || [null,null])[1];
    if (!tipo) return res.status(400).json({ erro: "O arquivo não corresponde à plataforma escolhida." });
    const limitePlataforma = plataforma === "navegador" ? LIMITES_ARQUIVO_PLATAFORMA.navegador : 500 * 1024 * 1024;
    if (tamanhoArquivoJogo > limitePlataforma) return res.status(413).json({ erro: "Este arquivo passa do limite de 500 MB para " + plataforma + "." });
    if (arquivoJogo && tipo === "zip") {
      // Não aceita zip sem index.html nem zip bomb: o jogo precisa abrir.
      let htmlDoZip = null;
      try { htmlDoZip = extrairIndexDoZip(arquivoJogo.buffer); }
      catch (erro) {
        if (erro.code === "ZIP_MUITO_GRANDE") return res.status(413).json({ erro: "O index.html dentro do .zip é grande demais (limite de 50 MB descompactado)." });
        return res.status(400).json({ erro: "O arquivo .zip parece estar estragado." });
      }
      if (htmlDoZip === null) return res.status(400).json({ erro: "O .zip precisa ter um arquivo index.html dentro." });
    }
    function dataUrlImagem(f) {
      if (!f) return null;
      if (f.size > MAX_IMAGEM_BYTES) return "grande";
      return "data:" + (f.mimetype || "image/png") + ";base64," + f.buffer.toString("base64");
    }
    const iconeUrl = dataUrlImagem(req.files && req.files.icone && req.files.icone[0]);
    if (iconeUrl === "grande") return res.status(400).json({ erro: "O ícone passa de 2 MB. Escolha uma imagem menor." });
    const bannerUrl = dataUrlImagem(req.files && req.files.banner && req.files.banner[0]);
    if (bannerUrl === "grande") return res.status(400).json({ erro: "O banner passa de 2 MB. Escolha uma imagem menor." });
    const fotosGaleria = (req.files && req.files.galeria) || [];
    if (fotosGaleria.some(f => f.size > MAX_IMAGEM_BYTES)) return res.status(400).json({ erro: "Cada imagem da galeria pode ter até 2 MB." });
    const galeriaUrls = fotosGaleria.map(f => "data:" + (f.mimetype || "image/jpeg") + ";base64," + f.buffer.toString("base64"));
    let trailerUrl = String(req.body.trailer_url || "").trim();
    if (trailerUrl) {
      try {
        const u = new URL(trailerUrl);
        const host = u.hostname.toLowerCase().replace(/^www\./, "");
        let videoId = "";
        if (host === "youtu.be") videoId = u.pathname.split("/").filter(Boolean)[0] || "";
        else if (host === "youtube.com" || host === "m.youtube.com") videoId = u.searchParams.get("v") || (u.pathname.startsWith("/embed/") || u.pathname.startsWith("/shorts/") ? u.pathname.split("/")[2] : "");
        if (!/^[A-Za-z0-9_-]{11}$/.test(videoId)) throw new Error("invalid");
        trailerUrl = "https://www.youtube-nocookie.com/embed/" + videoId;
      } catch (_) { return res.status(400).json({ erro: "Use um link válido de vídeo do YouTube para o trailer." }); }
    }
    const jogoIdBruto = req.body.jogo_id ? String(req.body.jogo_id).trim() : "";
    if (jogoIdBruto && !/^\d{1,10}$/.test(jogoIdBruto)) return res.status(400).json({ erro: "Identificador do jogo inválido." });
    const jogoId = jogoIdBruto ? Number(jogoIdBruto) : null;

    await migracaoFormatos;
    await migracaoVersoesPendentes;
    // Transação de verdade: um client dedicado do começo ao fim.
    // (BEGIN/COMMIT via pool.query cairia em conexões diferentes.)
    const client = await db.connect();
    let id = jogoId;
    let numeroVersao = null;
    let eraAprovado = false;
    let dadosPendentes = null;
    try {
      await client.query("BEGIN");
      await client.query("SET LOCAL statement_timeout = '180s'"); // upload grande não quebra no timeout geral
      let atual = null;
      if (id) {
        const dono = await client.query(
          `SELECT estudio_id, nome, descricao, categoria, como_jogar, idade_recomendada, controle, jogadores,
                  tem_som, funciona_offline, versao_jogo, icone_url, banner_url, galeria_urls, trailer_url,
                  status, revisao_status
           FROM jogos WHERE id = $1 FOR UPDATE`, [id]);
        if (!dono.rows[0]) { const e = new Error("Jogo não encontrado."); e.statusHttp = 404; throw e; }
        if (dono.rows[0].estudio_id !== req.estudio.id && req.estudio.email.toLowerCase() !== DONA_EMAIL) {
          const e = new Error("Esse jogo não é do seu estúdio."); e.statusHttp = 403; throw e;
        }
        atual = dono.rows[0];
        eraAprovado = atual.revisao_status === "aprovado";
      }
      dadosPendentes = {
        nome,
        descricao: descricao || (atual ? atual.descricao : ""),
        categoria,
        como_jogar: comoJogar || (atual ? atual.como_jogar : ""),
        idade_recomendada: idade,
        controle,
        jogadores,
        tem_som: temSom,
        funciona_offline: funcionaOffline,
        versao_jogo: versaoJogo,
        icone_url: iconeUrl || (atual ? atual.icone_url : null),
        banner_url: bannerUrl || (atual ? atual.banner_url : null),
        galeria_urls: galeriaUrls.length ? galeriaUrls : (atual ? atual.galeria_urls || [] : []),
        trailer_url: trailerUrl || (atual ? atual.trailer_url : null),
      };
      if (id && eraAprovado) {
        // Atualização de jogo aprovado: a versão publicada NÃO sai da
        // vitrine. Metadados e arquivo novos ficam pendentes até a
        // dona aprovar; se recusar, a publicada continua intacta.
        await client.query(
          "UPDATE jogos SET tem_pendente = TRUE, pendente_dados = $1::jsonb, pendente_motivo = NULL, atualizado_em = now() WHERE id = $2",
          [JSON.stringify(dadosPendentes), id]);
      } else if (id) {
        await client.query(
          `UPDATE jogos SET nome = $1, descricao = $2, categoria = $3, como_jogar = $4, idade_recomendada = $5,
                  controle = $6, jogadores = $7, tem_som = $8, funciona_offline = $9, versao_jogo = $10,
                  icone_url = $11, banner_url = $12, galeria_urls = $13::text[], trailer_url = $14,
                  revisao_status = 'em_revisao', revisao_motivo = NULL, revisado_em = NULL, revisado_por = NULL,
                  tem_pendente = TRUE, pendente_dados = $15::jsonb, pendente_motivo = NULL, atualizado_em = now()
           WHERE id = $16`,
          [dadosPendentes.nome, dadosPendentes.descricao, dadosPendentes.categoria, dadosPendentes.como_jogar,
           dadosPendentes.idade_recomendada, dadosPendentes.controle, dadosPendentes.jogadores, dadosPendentes.tem_som,
           dadosPendentes.funciona_offline, dadosPendentes.versao_jogo, dadosPendentes.icone_url, dadosPendentes.banner_url,
           dadosPendentes.galeria_urls, dadosPendentes.trailer_url, JSON.stringify(dadosPendentes), id]);
      } else {
        const novo = await client.query(
          `INSERT INTO jogos (estudio_id, nome, descricao, categoria, como_jogar, idade_recomendada, controle, jogadores,
                  tem_som, funciona_offline, versao_jogo, icone_url, banner_url, galeria_urls, trailer_url,
                  revisao_status, tem_pendente, pendente_dados)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, 'em_revisao', TRUE, $16::jsonb) RETURNING id`,
          [req.estudio.id, dadosPendentes.nome, dadosPendentes.descricao, dadosPendentes.categoria, dadosPendentes.como_jogar,
           dadosPendentes.idade_recomendada, dadosPendentes.controle, dadosPendentes.jogadores, dadosPendentes.tem_som,
           dadosPendentes.funciona_offline, dadosPendentes.versao_jogo, dadosPendentes.icone_url, dadosPendentes.banner_url,
           dadosPendentes.galeria_urls, dadosPendentes.trailer_url, JSON.stringify(dadosPendentes)]);
        id = novo.rows[0].id;
      }
      // Uma pendência por vez: a anterior não decidida é descartada
      // (fica guardada como 'recusada', não é apagada).
      await client.query("UPDATE versoes_jogo SET status = 'recusada' WHERE jogo_id = $1 AND status = 'pendente'", [id]);
      const v = await client.query("SELECT GREATEST(COALESCE((SELECT MAX(numero) FROM versoes_jogo WHERE jogo_id = $1), 0), COALESCE((SELECT MAX(numero_versao) FROM arquivos_jogo WHERE jogo_id = $1), 0)) + 1 AS proximo", [id]);
      numeroVersao = Number(v.rows[0].proximo);
      await client.query(
        `INSERT INTO versoes_jogo (jogo_id, numero, tipo_arquivo, nome_arquivo, tamanho_bytes, conteudo_html, arquivo_zip, arquivo_url, status)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'pendente')`,
        [id, numeroVersao, tipo, nomeArquivoJogo, tamanhoArquivoJogo,
         arquivoJogo && tipo === "html" ? arquivoJogo.buffer.toString("utf-8") : null,
         arquivoJogo && tipo !== "html" ? arquivoJogo.buffer : null, urlArquivoJogo]);
      if (uploadId) {
        const consumido = await client.query(
          "UPDATE uploads_jogos SET status = 'consumido', consumido_em = now() WHERE upload_id = $1 AND estudio_id = $2 AND status = 'pronto' RETURNING upload_id",
          [uploadId, req.estudio.id]);
        if (!consumido.rows[0]) { const e = new Error("Esse envio já foi usado em outra publicação."); e.statusHttp = 409; throw e; }
      }
      await client.query("COMMIT");
    } catch (erro) {
      await client.query("ROLLBACK").catch(() => {});
      if (erro.statusHttp) return res.status(erro.statusHttp).json({ erro: erro.message });
      console.error("ERRO AO PUBLICAR JOGO:", erro.message);
      return res.status(500).json({ erro: "Não deu para publicar o jogo." });
    } finally { client.release(); }
    invalidarCachesJogos(id, false);
    const nomePlataforma = {navegador:"Navegador",windows:"Windows",android:"Android",linux:"Linux"}[plataforma];
    const cadastroJogo = await db.query("SELECT e.nome AS estudio, e.email AS estudio_email FROM jogos j JOIN estudios e ON e.id=j.estudio_id WHERE j.id=$1", [id]);
    if (cadastroJogo.rows[0]) {
      const jogo = cadastroJogo.rows[0];
      void enviarEmail({
        para: ADMIN_EMAIL,
        assunto: jogoId ? "Atualização aguardando aprovação na WX Store" : "Novo jogo aguardando aprovação na WX Store",
        texto: `${jogoId ? "Uma atualização" : "Um novo jogo"} foi enviado para revisão.${eraAprovado ? " A versão atual continua na vitrine até a aprovação." : ""}\n\nJogo: ${dadosPendentes.nome}\nEstúdio: ${jogo.estudio}\nE-mail do estúdio: ${jogo.estudio_email}\nVersão enviada: ${numeroVersao}\nPlataforma: ${nomePlataforma}\n\nAcesse o painel da dona para revisar.`
      });
    }
    return res.status(201).json({
      ok: true, jogo_id: id, versao: numeroVersao, plataformas: [nomePlataforma],
      revisao_status: eraAprovado ? "aprovado" : "em_revisao", tem_pendente: true,
      aviso: eraAprovado
        ? "Atualização enviada para revisão. A versão atual continua na vitrine até a dona aprovar a nova."
        : "Seu jogo foi enviado para revisão. Ele aparece na loja depois que a dona aprovar."
    });
  } catch (erro) {
    console.error("ERRO AO PUBLICAR JOGO:", erro.message);
    return res.status(500).json({ erro: "Não deu para publicar o jogo." });
  }
});

app.use((erro, req, res, next) => {
  if (erro && erro.code === "LIMIT_FILE_SIZE") return res.status(413).json({ erro: "Um dos arquivos passa do limite técnico de 75 MB." });
  if (erro && erro.code === "LIMIT_FILE_COUNT") return res.status(400).json({ erro: "Envie apenas um arquivo de jogo, um ícone, um banner e até 5 imagens na galeria." });
  if (erro && (erro.code === "LIMIT_FIELD_COUNT" || erro.code === "LIMIT_PART_COUNT" || erro.code === "LIMIT_FIELD_VALUE")) return res.status(400).json({ erro: "O formulário tem campos ou anexos demais. Confira os arquivos e tente novamente." });
  if (erro && (/Formato de arquivo/.test(erro.message) || /Envie uma imagem válida/.test(erro.message))) return res.status(400).json({ erro: erro.message });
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

app.get("/api/painel/emails", exigirLogin, exigirDona, async (req, res) => {
  const db = bancoOuErro(res); if (!db) return;
  try {
    await migracaoEmails;
    const r = await db.query("SELECT id,tipo,destinatario,assunto,status,provider_id,erro,criado_em FROM email_logs ORDER BY criado_em DESC LIMIT 100");
    res.json({ emails: r.rows });
  } catch (erro) { res.status(500).json({ erro: "Não deu para carregar o histórico de e-mails." }); }
});

app.post("/api/painel/emails", exigirLogin, exigirDona, async (req, res) => {
  const db = bancoOuErro(res); if (!db) return;
  const estudioId = Number(req.body.estudio_id);
  const assunto = String(req.body.assunto || "").trim().slice(0, 160);
  const texto = String(req.body.mensagem || "").trim().slice(0, 8000);
  if (!Number.isInteger(estudioId) || estudioId <= 0 || !assunto || !texto) {
    return res.status(400).json({ erro: "Escolha um estúdio e preencha o assunto e a mensagem." });
  }
  try {
    const r = await db.query("SELECT email,nome FROM estudios WHERE id=$1", [estudioId]);
    if (!r.rows.length) return res.status(404).json({ erro: "Estúdio não encontrado." });
    const destino = r.rows[0];
    const resultado = await enviarEmail({
      para: destino.email,
      assunto,
      texto: `Olá, ${destino.nome}!\\n\\n${texto}\\n\\nWX Store`,
      tipo: "manual"
    });
    if (!resultado.ok) return res.status(502).json({ erro: "O Resend não confirmou o envio: " + (resultado.motivo || "falha desconhecida") });
    res.json({ ok: true, destinatario: destino.email });
  } catch (erro) { res.status(500).json({ erro: "Não foi possível enviar o comunicado." }); }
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

app.patch("/api/painel/saques/:id", exigirLogin, exigirDona, async (req, res) => {
  const id = idDaRota(req, res); if (id === null) return;
  const db = bancoOuErro(res); if (!db) return;
  const status = String(req.body.status || "");
  if (!["aprovado", "pago", "recusado"].includes(status)) return res.status(400).json({ erro: "Status inválido." });
  try {
    const r = await db.query("UPDATE saques SET status = $1, motivo_recusa = $2, resolvido_em = now() WHERE id = $3 RETURNING id",
      [status, req.body.motivo_recusa || null, id]);
    if (!r.rows[0]) return res.status(404).json({ erro: "Saque não encontrado." });
    res.json({ ok: true });
  } catch (erro) { res.status(500).json({ erro: "Não deu para atualizar o saque." }); }
});

app.get("/api/painel/revisao", exigirLogin, exigirDona, async (req, res) => {
  const db = bancoOuErro(res); if (!db) return;
  try {
    await migracaoVersoesPendentes;
    const r = await db.query(
      `SELECT j.id, j.nome, j.descricao, j.categoria, j.como_jogar, j.idade_recomendada, j.controle,
              j.status, j.revisao_status, j.revisao_motivo, j.revisado_em, j.tem_pendente, j.pendente_motivo,
              (j.pendente_dados - 'icone_url' - 'banner_url' - 'galeria_urls') AS pendente_dados,
              j.criado_em, e.nome AS estudio, e.email AS estudio_email,
              (SELECT numero FROM versoes_jogo v WHERE v.jogo_id = j.id AND v.status = 'publicada' ORDER BY numero DESC LIMIT 1) AS versao_publicada,
              (SELECT numero FROM versoes_jogo v WHERE v.jogo_id = j.id AND v.status = 'pendente' ORDER BY numero DESC LIMIT 1) AS versao_pendente,
              COALESCE(
                (SELECT numero FROM versoes_jogo v WHERE v.jogo_id = j.id AND v.status = 'pendente' ORDER BY numero DESC LIMIT 1),
                (SELECT numero FROM versoes_jogo v WHERE v.jogo_id = j.id AND v.status = 'publicada' ORDER BY numero DESC LIMIT 1)
              ) AS versao_atual
       FROM jogos j JOIN estudios e ON e.id = j.estudio_id
       ORDER BY CASE WHEN j.tem_pendente OR j.revisao_status = 'em_revisao' THEN 0 WHEN j.revisao_status = 'recusado' THEN 1 ELSE 2 END,
                j.criado_em DESC`);
    res.json({ jogos: r.rows });
  } catch (erro) { res.status(500).json({ erro: "Não deu para listar os jogos em revisão." }); }
});

app.patch("/api/painel/jogos/:id/revisao", exigirLogin, exigirDona, async (req, res) => {
  const id = idDaRota(req, res); if (id === null) return;
  const db = bancoOuErro(res); if (!db) return;
  const decisao = String((req.body && req.body.decisao) || "");
  if (!["aprovado", "recusado"].includes(decisao)) return res.status(400).json({ erro: "Decisão inválida: escolha aprovar ou recusar." });
  const motivo = String((req.body && req.body.motivo) || "").trim().slice(0, 500) || null;
  if (decisao === "recusado" && !motivo) {
    return res.status(400).json({ erro: "Para recusar, escreva o motivo. O estúdio vai ver o motivo." });
  }
  await migracaoVersoesPendentes;
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    const aplicarDuplicados = req.body.aplicar_duplicados === true;
    const alvos = await client.query(
      `SELECT j.id, j.estudio_id, j.nome, j.descricao, j.categoria, j.como_jogar, j.idade_recomendada, j.controle,
              j.jogadores, j.tem_som, j.funciona_offline, j.versao_jogo, j.icone_url, j.banner_url, j.galeria_urls,
              j.trailer_url, j.status, j.revisao_status, j.tem_pendente, j.pendente_dados
       FROM jogos j
       WHERE j.id = $1
          OR ($2::boolean
              AND j.estudio_id = (SELECT base.estudio_id FROM jogos base WHERE base.id = $1)
              AND lower(regexp_replace(btrim(j.nome), '\s+', ' ', 'g')) =
                  (SELECT lower(regexp_replace(btrim(base.nome), '\s+', ' ', 'g')) FROM jogos base WHERE base.id = $1))
       ORDER BY j.id
       FOR UPDATE OF j`,
      [id, aplicarDuplicados]);
    if (!alvos.rows.length) {
      await client.query("ROLLBACK");
      return res.status(404).json({ erro: "Jogo não encontrado." });
    }
    const resultados = [];
    for (const jogo of alvos.rows) {
      // Duplicado já publicado e sem pendência não é mexido: a decisão
      // é sobre a pendência do jogo escolhido (e duplicados em revisão).
      if (jogo.id !== id && jogo.revisao_status === "aprovado" && !jogo.tem_pendente) continue;
      if (decisao === "aprovado") {
        const d = jogo.tem_pendente ? jogo.pendente_dados : null;
        if (d) {
          // Publica a pendente: aplica os metadados guardados.
          await client.query(
            `UPDATE jogos SET nome = $1, descricao = $2, categoria = $3, como_jogar = $4, idade_recomendada = $5,
                    controle = $6, jogadores = $7, tem_som = $8, funciona_offline = $9, versao_jogo = $10,
                    icone_url = $11, banner_url = $12, galeria_urls = $13::text[], trailer_url = $14,
                    revisao_status = 'aprovado', status = 'no_ar', revisao_motivo = NULL, revisado_em = now(),
                    revisado_por = $15, tem_pendente = FALSE, pendente_dados = NULL, pendente_motivo = NULL,
                    atualizado_em = now()
             WHERE id = $16`,
            [d.nome || jogo.nome,
             d.descricao !== undefined && d.descricao !== null ? d.descricao : jogo.descricao,
             d.categoria || jogo.categoria,
             d.como_jogar !== undefined && d.como_jogar !== null ? d.como_jogar : jogo.como_jogar,
             d.idade_recomendada || jogo.idade_recomendada, d.controle || jogo.controle,
             d.jogadores || jogo.jogadores, d.tem_som || jogo.tem_som,
             d.funciona_offline || jogo.funciona_offline, d.versao_jogo || jogo.versao_jogo,
             d.icone_url !== undefined ? d.icone_url : jogo.icone_url,
             d.banner_url !== undefined ? d.banner_url : jogo.banner_url,
             Array.isArray(d.galeria_urls) ? d.galeria_urls : jogo.galeria_urls || [],
             d.trailer_url !== undefined ? d.trailer_url : jogo.trailer_url,
             req.estudio.email, jogo.id]);
        } else {
          await client.query(
            `UPDATE jogos SET revisao_status = 'aprovado', status = 'no_ar', revisao_motivo = NULL,
                    revisado_em = now(), revisado_por = $1, tem_pendente = FALSE, pendente_dados = NULL,
                    pendente_motivo = NULL, atualizado_em = now()
             WHERE id = $2`,
            [req.estudio.email, jogo.id]);
        }
        await client.query("UPDATE versoes_jogo SET status = 'publicada' WHERE jogo_id = $1 AND status = 'pendente'", [jogo.id]);
        resultados.push({ id: jogo.id, nome: (d && d.nome) || jogo.nome, revisao_status: "aprovado", tem_pendente: false });
      } else {
        // Recusa descarta só a pendente.
        await client.query("UPDATE versoes_jogo SET status = 'recusada' WHERE jogo_id = $1 AND status = 'pendente'", [jogo.id]);
        if (jogo.revisao_status === "aprovado") {
          // Era atualização: a versão publicada continua na vitrine.
          await client.query(
            `UPDATE jogos SET tem_pendente = FALSE, pendente_dados = NULL, pendente_motivo = $1,
                    revisado_em = now(), revisado_por = $2, atualizado_em = now()
             WHERE id = $3`,
            [motivo, req.estudio.email, jogo.id]);
          resultados.push({ id: jogo.id, nome: jogo.nome, revisao_status: "aprovado", tem_pendente: false, atualizacao_recusada: true });
        } else {
          await client.query(
            `UPDATE jogos SET revisao_status = 'recusado', status = 'oculto', revisao_motivo = $1,
                    revisado_em = now(), revisado_por = $2, tem_pendente = FALSE, pendente_dados = NULL,
                    pendente_motivo = $1, atualizado_em = now()
             WHERE id = $3`,
            [motivo, req.estudio.email, jogo.id]);
          resultados.push({ id: jogo.id, nome: jogo.nome, revisao_status: "recusado", tem_pendente: false });
        }
      }
    }
    await client.query("COMMIT");
    // Cache: aprovação/rejeição sempre invalida. Na recusa, apaga
    // também a reserva stale para não ressuscitar jogo recusado.
    invalidarCachesJogos(null, decisao === "recusado");
    for (const resultado of resultados) {
      espelharEventoWxDatabase(decisao === "aprovado" ? "game.approved" : "game.rejected", { jogo_id: resultado.id });
    }
    const destinatarios = await db.query(
      "SELECT DISTINCT e.email, e.nome AS estudio, j.id AS jogo_id, j.nome AS jogo FROM jogos j JOIN estudios e ON e.id=j.estudio_id WHERE j.id = ANY($1::int[])",
      [resultados.map(j => j.id)]
    );
    const resultadoPorId = new Map(resultados.map(j => [j.id, j]));
    for (const destino of destinatarios.rows) {
      const resultado = resultadoPorId.get(destino.jogo_id);
      const atualizacaoRecusada = Boolean(resultado && resultado.atualizacao_recusada);
      void enviarEmail({
        para: destino.email,
        assunto: decisao === "aprovado" ? `Seu jogo foi aprovado: ${destino.jogo}` : `Atualização sobre seu jogo: ${destino.jogo}`,
        texto: decisao === "aprovado"
          ? `Olá, ${destino.estudio}!\n\nSeu jogo "${destino.jogo}" foi aprovado e já pode aparecer na vitrine da WX Store.\n\nObrigado por publicar na WX Store!`
          : atualizacaoRecusada
            ? `Olá, ${destino.estudio}.\n\nA atualização do jogo "${destino.jogo}" foi recusada na revisão da WX Store. A versão que já estava na vitrine continua no ar, sem mudança.\n\nMotivo informado pela equipe: ${motivo}\n\nVocê pode corrigir e enviar uma nova atualização para revisão.`
            : `Olá, ${destino.estudio}.\n\nO jogo "${destino.jogo}" foi recusado na revisão da WX Store.\n\nMotivo informado pela equipe: ${motivo}\n\nVocê pode corrigir o jogo e enviar uma nova versão para revisão.`
      });
    }
    return res.json({ ok: true, jogos: resultados, quantidade: resultados.length });
  } catch (erro) {
    await client.query("ROLLBACK").catch(() => {});
    console.error("ERRO NA REVISÃO:", erro.message);
    return res.status(500).json({ erro: "Não deu para decidir a revisão." });
  } finally { client.release(); }
});

app.patch("/api/painel/jogos/:id", exigirLogin, exigirDona, async (req, res) => {
  const id = idDaRota(req, res); if (id === null) return;
  const db = bancoOuErro(res); if (!db) return;
  const status = String((req.body && req.body.status) || "");
  if (!["no_ar", "fora_do_ar", "oculto"].includes(status)) return res.status(400).json({ erro: "Status inválido." });
  try {
    const r = await db.query("UPDATE jogos SET status = $1, atualizado_em = now() WHERE id = $2 RETURNING id", [status, id]);
    if (!r.rows[0]) return res.status(404).json({ erro: "Jogo não encontrado." });
    invalidarCachesJogos(id, status !== "no_ar");
    res.json({ ok: true });
  } catch (erro) { res.status(500).json({ erro: "Não deu para mudar o jogo." }); }
});

app.delete("/api/painel/jogos/:id", exigirLogin, exigirDona, async (req, res) => {
  const id = idDaRota(req, res); if (id === null) return;
  const db = bancoOuErro(res); if (!db) return;
  try {
    const r = await db.query("DELETE FROM jogos WHERE id = $1 RETURNING id", [id]);
    if (!r.rows[0]) return res.status(404).json({ erro: "Jogo não encontrado." });
    invalidarCachesJogos(id, true);
    res.json({ ok: true });
  } catch (erro) { res.status(500).json({ erro: "Não deu para apagar o jogo." }); }
});

// Diagnóstico separado do health check do Render: mostra se o banco responde.
app.get("/saude/banco", async (req, res) => {
  if (!pool) {
    return res.status(503).json({ ok: false, servico: "wx-store", banco: "nao_configurado" });
  }
  try {
    await pool.query("SELECT 1");
    return res.json({ ok: true, servico: "wx-store", banco: "ok", hora: new Date().toISOString() });
  } catch (erro) {
    console.error("Diagnóstico do banco falhou:", erro.message);
    return res.status(503).json({
      ok: false,
      servico: "wx-store",
      banco: "erro",
      mensagem: "Banco indisponível. Confira a conexão e os limites do provedor."
    });
  }
});

app.use("/api", (req, res) => res.status(404).json({ erro: "Rota não encontrada." }));
app.use((erro, req, res, next) => {
  console.error("Erro não tratado:", erro && erro.message);
  if (res.headersSent) return next(erro);
  return res.status(500).json({ erro: "Erro interno. Tente de novo em instantes." });
});

// ------------------------------------------------------------
// Liga o servidor.
// ------------------------------------------------------------
app.listen(PORT, () => {
  console.log(`WX STORE no ar na porta ${PORT}. Banco configurado: ${Boolean(DATABASE_URL)}`);
});
