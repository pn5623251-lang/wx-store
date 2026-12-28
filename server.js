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
      if (dono.rows[0].estudio_id !== req.estudio.id && req.estudio.email.toLowerCase() !== DONA_EMAIL) {
        await db.query("ROLLBACK"); return res.status(403).json({ erro: "Esse jogo não é do seu estúdio." });
      }
      await db.query("UPDATE jogos SET nome = $1, descricao = $2, categoria = $3, atualizado_em = now() WHERE id = $4",
        [nome, descricao, categoria, id]);
    } else {
      const novo = await db.query(
        "INSERT INTO jogos (estudio_id, nome, descricao, categoria) VALUES ($1, $2, $3, $4) RETURNING id",
        [req.estudio.id, nome, descricao, categoria]);
      id = novo.rows[0].id;
    }
    const v = await db.query("SELECT COALESCE(MAX(numero), 0) + 1 AS proximo FROM versoes_jogo WHERE jogo_id = $1", [id]);
    await db.query(
      `INSERT INTO versoes_jogo (jogo_id, numero, tipo_arquivo, nome_arquivo, tamanho_bytes, conteudo_html, arquivo_zip)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [id, v.rows[0].proximo, tipo, req.file.originalname, req.file.size,
       tipo === "html" ? req.file.buffer.toString("utf-8") : null,
       tipo === "zip" ? req.file.buffer : null]);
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
    const r = await db.query(
      `SELECT e.id, e.nome, e.email, e.telefone, e.criado_em,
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
    await db.query("INSERT INTO doacoes (valor_centavos, nome_doador, mensagem) VALUES ($1, $2, $3)",
      [valor, String(req.body.nome_doador || "").trim().slice(0, 100) || null, String(req.body.mensagem || "").trim().slice(0, 500) || null]);
    res.status(201).json({ ok: true, aviso: "Obrigada! A doação entra na conta quando a dona confirmar que o Pix chegou." });
  } catch (erro) { res.status(500).json({ erro: "Não deu para registrar a doação." }); }
});

app.listen(PORT, () => {
  console.log(`WX STORE no ar na porta ${PORT}. Banco configurado: ${Boolean(DATABASE_URL)}`);
});
