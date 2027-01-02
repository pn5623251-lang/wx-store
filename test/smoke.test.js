import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

async function portaLivre() {
  const servidor = net.createServer();
  await new Promise((resolve, reject) => {
    servidor.once("error", reject);
    servidor.listen(0, "127.0.0.1", resolve);
  });
  const porta = servidor.address().port;
  await new Promise((resolve, reject) => servidor.close(erro => erro ? reject(erro) : resolve()));
  return porta;
}

test("servidor inicia, mantém a loja pública e as páginas institucionais acessíveis", async t => {
  const port = await portaLivre();
  const child = spawn(process.execPath, ["server.js"], {
    cwd: root,
    env: {
      ...process.env,
      PORT: String(port),
      DATABASE_URL: "",
      UPSTASH_BLOB_TOKEN: "",
      SESSION_SECRET: "test-only-secret-not-used-in-production",
      WX_DATABASE_URL: "",
      WX_DATABASE_API_KEY: ""
    },
    stdio: ["ignore", "pipe", "pipe"]
  });

  let logs = "";
  child.stdout.on("data", chunk => { logs += chunk.toString(); });
  child.stderr.on("data", chunk => { logs += chunk.toString(); });
  t.after(() => { if (!child.killed) child.kill("SIGTERM"); });

  const base = `http://127.0.0.1:${port}`;
  let pronto = false;
  for (let tentativa = 0; tentativa < 60; tentativa++) {
    if (child.exitCode !== null) break;
    try {
      const resposta = await fetch(base + "/saude");
      if (resposta.ok) { pronto = true; break; }
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.equal(pronto, true, `Servidor não iniciou. Logs: ${logs}`);

  const saude = await fetch(base + "/saude");
  assert.equal(saude.status, 200);
  const estado = await saude.json();
  assert.equal(estado.ok, true);
  assert.equal(estado.servico, "wx-store");
  assert.equal(estado.banco, "nao_configurado");

  const diagnosticoBanco = await fetch(base + "/saude/banco");
  assert.equal(diagnosticoBanco.status, 503);
  assert.equal((await diagnosticoBanco.json()).banco, "nao_configurado");

  const pagina = await fetch(base + "/");
  assert.equal(pagina.status, 200);
  const html = await pagina.text();
  assert.match(html, /WX STORE/i);
  assert.match(html, /A vitrine está sendo atualizada/i);
  assert.match(html, /Sobre a WX STORE/i);
  assert.match(html, /Política de Privacidade/i);
  assert.match(html, /Termos de Uso/i);
  assert.match(html, /Política de Cookies/i);

  for (const caminho of ["/sobre", "/contato", "/privacidade", "/termos", "/cookies"]) {
    const resposta = await fetch(base + caminho);
    assert.equal(resposta.status, 200, `A página ${caminho} precisa abrir.`);
    assert.match(await resposta.text(), /WX STORE/i);
  }

  const jogos = await fetch(base + "/api/jogos");
  assert.equal(jogos.status, 503);

  // Cabeçalhos de segurança das páginas da loja (sem CSP restritiva
  // de script, para não quebrar AdSense/YouTube).
  assert.equal(pagina.headers.get("x-content-type-options"), "nosniff");
  assert.equal(pagina.headers.get("x-frame-options"), "SAMEORIGIN");
  assert.match(pagina.headers.get("content-security-policy") || "", /frame-ancestors 'self'/);
  assert.ok(pagina.headers.get("referrer-policy"));

  // WX Database opcional desligado: responde sem segredo nenhum.
  const saudeWx = await fetch(base + "/saude/wx-database");
  assert.equal(saudeWx.status, 200);
  const estadoWx = await saudeWx.json();
  assert.equal(estadoWx.configurado, false);
  assert.equal(estadoWx.estado, "nao_configurado");
  assert.equal(JSON.stringify(estadoWx).includes("WX_DATABASE_API_KEY"), false);

  // IDs inválidos são recusados antes de qualquer consulta.
  assert.equal((await fetch(base + "/api/jogos/abc")).status, 400);
  assert.equal((await fetch(base + "/api/jogos/0")).status, 400);
  const jogarInvalido = await fetch(base + "/api/jogos/abc/jogar");
  assert.equal(jogarInvalido.status, 400);
  // Jogo de terceiro sempre isolado, mesmo em navegação direta.
  assert.match(jogarInvalido.headers.get("content-security-policy") || "", /sandbox allow-scripts/);
  assert.equal(jogarInvalido.headers.get("x-content-type-options"), "nosniff");
  assert.equal(jogarInvalido.headers.get("referrer-policy"), "no-referrer");
  const baixarInvalido = await fetch(base + "/api/jogos/abc/baixar");
  assert.equal(baixarInvalido.status, 400);
  assert.equal(baixarInvalido.headers.get("x-content-type-options"), "nosniff");

  // Curtir sem aparelho é erro de validação; com aparelho e sem
  // banco, 503 (nunca alterna curtida sem conferir o jogo).
  const curtirSemAparelho = await fetch(base + "/api/jogos/1/curtir", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: "{}"
  });
  assert.equal(curtirSemAparelho.status, 400);
  const curtirSemBanco = await fetch(base + "/api/jogos/1/curtir", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ aparelho: "teste", idempotency_key: "teste-1" })
  });
  assert.equal(curtirSemBanco.status, 503);

  assert.equal((await fetch(base + "/api/rota-que-nao-existe")).status, 404);

  // Limite de taxa: entrar demais seguidas vira 429 mesmo sem banco.
  let ultimoStatus = 0;
  for (let i = 0; i < 11; i++) {
    const r = await fetch(base + "/api/estudios/entrar", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: "{}"
    });
    ultimoStatus = r.status;
  }
  assert.equal(ultimoStatus, 429);

  // Limite de taxa: criar estúdio demais seguidas vira 429.
  ultimoStatus = 0;
  for (let i = 0; i < 6; i++) {
    const r = await fetch(base + "/api/estudios", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: "{}"
    });
    ultimoStatus = r.status;
  }
  assert.equal(ultimoStatus, 429);
});

test("sem SESSION_SECRET forte, sobe com segredo efêmero, loga erro grave e mantém a vitrine", async t => {
  const port = await portaLivre();
  const child = spawn(process.execPath, ["server.js"], {
    cwd: root,
    env: {
      ...process.env,
      PORT: String(port),
      DATABASE_URL: "",
      UPSTASH_BLOB_TOKEN: "",
      SESSION_SECRET: "",
      WX_DATABASE_URL: "",
      WX_DATABASE_API_KEY: ""
    },
    stdio: ["ignore", "pipe", "pipe"]
  });
  let logs = "";
  child.stdout.on("data", chunk => { logs += chunk.toString(); });
  child.stderr.on("data", chunk => { logs += chunk.toString(); });
  t.after(() => { if (!child.killed) child.kill("SIGTERM"); });

  const base = `http://127.0.0.1:${port}`;
  let pronto = false;
  for (let tentativa = 0; tentativa < 60; tentativa++) {
    if (child.exitCode !== null) break;
    try {
      const resposta = await fetch(base + "/saude");
      if (resposta.ok) { pronto = true; break; }
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.equal(pronto, true, `Servidor não iniciou. Logs: ${logs}`);
  assert.match(logs, /SESSION_SECRET ausente ou fraco/);
  const pagina = await fetch(base + "/");
  assert.equal(pagina.status, 200);
});
