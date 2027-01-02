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

test("servidor inicia, mantém os endpoints de saúde e exibe a manutenção", async t => {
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
  assert.equal(pagina.status, 503);
  assert.match(await pagina.text(), /Manutenção em andamento/i);
  assert.match((await (await fetch(base + "/")).text()), /Estamos preparando novidades/i);

  const jogos = await fetch(base + "/api/jogos");
  assert.equal(jogos.status, 503);
});
