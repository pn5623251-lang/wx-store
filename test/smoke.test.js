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
      SESSION_SECRET: "test-only-secret-not-used-in-production"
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
});
