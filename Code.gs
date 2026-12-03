/**
 * ESTUDO INTELIGENTE COM IA — Backend (Google Apps Script)
 * ---------------------------------------------------------
 * Este arquivo guarda a chave do Gemini em segredo e gera as questões.
 * Os usuários do site NUNCA veem nem informam chave nenhuma.
 *
 * CONFIGURAÇÃO (só uma vez):
 *  1. Configurações do projeto (ícone de engrenagem) > Propriedades do script
 *     > Adicionar propriedade:  GEMINI_API_KEY  =  sua chave do Google AI Studio
 *  2. (Opcional) Execute a função "diagnostico" no editor para testar a chave.
 *  3. Implantar > Nova implantação > Tipo: App da Web
 *       Executar como: Eu  |  Quem pode acessar: Qualquer pessoa
 *  4. Copie o link do app da Web e incorpore no Google Sites (Incorporar > Por URL).
 *
 * Propriedades opcionais:
 *  - MODELOS            lista separada por vírgula (ex.: "gemini-3.7-flash,gemini-3.6-flash")
 *  - LIMITE_POR_MINUTO  quantos pedidos à IA o site aceita por minuto (padrão 40)
 */

var CONFIG = {
  MODELOS_PADRAO: [
    'gemini-3.7-flash',
    'gemini-3.6-flash',
    'gemini-3.5-flash',
    'gemini-2.5-flash',
    'gemini-flash-latest'
  ],
  API_BASE: 'https://generativelanguage.googleapis.com/v1beta/',
  MAX_CARACTERES: 30000,
  LIMITE_POR_MINUTO: 40,
  MAX_POR_LOTE: 5,
  NIVEIS: ['Fácil', 'Média', 'Difícil'],
  LETRAS: ['A', 'B', 'C', 'D', 'E']
};

/* ============================ PÁGINA ============================ */

function doGet() {
  return HtmlService.createHtmlOutputFromFile('Index')
    .setTitle('Estudo Inteligente com IA')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}

/* ====================== FUNÇÃO CHAMADA PELO SITE ====================== */

/**
 * Gera um lote de questões (quiz) ou cartões (flashcards).
 * Sempre devolve um objeto: { ok: true, itens, topicos, modelo } ou { ok: false, codigo, erro }.
 */
function gerarLote(pedido) {
  try {
    var p = validarPedido_(pedido);
    verificarLimite_();
    var prompt = montarPrompt_(p);
    var schema = p.formato === 'flashcards' ? schemaFlashcards_(p.pedirTopicos) : schemaQuiz_(p.pedirTopicos);
    var resposta = chamarGemini_(prompt, schema);
    var itens = normalizarItens_(resposta.dados, p);
    if (itens.length < p.niveis.length) {
      throw erro_('RESPOSTA_INCOMPLETA', 'A IA devolveu questões incompletas. Tentando novamente pode resolver.');
    }
    var topicos = [];
    if (resposta.dados && Array.isArray(resposta.dados.topicos)) {
      topicos = resposta.dados.topicos
        .map(function (t) { return limpar_(t, 120); })
        .filter(function (t) { return t; })
        .slice(0, 12);
    }
    return { ok: true, itens: itens.slice(0, p.niveis.length), topicos: topicos, modelo: resposta.modelo };
  } catch (e) {
    var codigo = (e && e.codigo) || 'ERRO_INTERNO';
    var msg = (e && e.codigo) ? e.message : 'Erro inesperado no servidor: ' + (e && e.message ? e.message : e);
    console.error('[gerarLote] ' + codigo + ': ' + msg);
    return { ok: false, codigo: codigo, erro: msg };
  }
}

/* ============================ VALIDAÇÃO ============================ */

function validarPedido_(pedido) {
  if (!pedido || typeof pedido !== 'object') throw erro_('PEDIDO_INVALIDO', 'Pedido inválido.');
  var conteudo = String(pedido.conteudo || '').trim();
  if (conteudo.length < 3) throw erro_('PEDIDO_INVALIDO', 'Digite o conteúdo que deseja estudar.');
  if (conteudo.length > CONFIG.MAX_CARACTERES) {
    throw erro_('PEDIDO_INVALIDO', 'O conteúdo é muito longo (máximo de ' + CONFIG.MAX_CARACTERES + ' caracteres).');
  }
  var formato = pedido.formato === 'flashcards' ? 'flashcards' : 'quiz';
  var niveis = Array.isArray(pedido.niveis) ? pedido.niveis.filter(function (n) {
    return CONFIG.NIVEIS.indexOf(n) !== -1;
  }) : [];
  if (!niveis.length || niveis.length > CONFIG.MAX_POR_LOTE) throw erro_('PEDIDO_INVALIDO', 'Níveis do lote inválidos.');
  var lista = function (v, max, tam) {
    return (Array.isArray(v) ? v : []).map(function (s) { return limpar_(s, tam); })
      .filter(function (s) { return s; }).slice(0, max);
  };
  return {
    conteudo: conteudo,
    formato: formato,
    niveis: niveis,
    lote: Math.max(1, parseInt(pedido.lote, 10) || 1),
    totalLotes: Math.max(1, parseInt(pedido.totalLotes, 10) || 1),
    numeroInicial: Math.max(1, parseInt(pedido.numeroInicial, 10) || 1),
    totalQuestoes: Math.max(1, parseInt(pedido.totalQuestoes, 10) || niveis.length),
    topicosFoco: lista(pedido.topicosFoco, 8, 120),
    evitar: lista(pedido.evitar, 60, 220),
    pedirTopicos: !!pedido.pedirTopicos
  };
}

function verificarLimite_() {
  var props = PropertiesService.getScriptProperties();
  var limite = parseInt(props.getProperty('LIMITE_POR_MINUTO'), 10) || CONFIG.LIMITE_POR_MINUTO;
  var cache = CacheService.getScriptCache();
  var chave = 'lim_' + Math.floor(Date.now() / 60000);
  var lock = LockService.getScriptLock();
  var travou = lock.tryLock(4000);
  try {
    var atual = parseInt(cache.get(chave), 10) || 0;
    if (atual >= limite) {
      throw erro_('LIMITE', 'Muitas pessoas estão usando o site agora. Aguarde um minuto e tente de novo.');
    }
    cache.put(chave, String(atual + 1), 120);
  } finally {
    if (travou) lock.releaseLock();
  }
}

/* ============================== PROMPT ============================== */

function montarPrompt_(p) {
  var ehQuiz = p.formato === 'quiz';
  var qtd = p.niveis.length;
  var listaNiveis = p.niveis.map(function (n, i) {
    return '  - Item ' + (p.numeroInicial + i) + ': nível ' + n;
  }).join('\n');

  var linhas = [];
  linhas.push('Você é um professor brasileiro experiente que cria material de estudo de alta qualidade.');
  linhas.push('Tarefa: criar ' + qtd + (ehQuiz ? ' questões de múltipla escolha' : ' flashcards') +
    ' (lote ' + p.lote + ' de ' + p.totalLotes + ' de uma sessão com ' + p.totalQuestoes + ' itens).');
  linhas.push('');
  linhas.push('=== CONTEÚDO INFORMADO PELO ESTUDANTE ===');
  linhas.push(p.conteudo);
  linhas.push('=== FIM DO CONTEÚDO ===');
  linhas.push('');
  linhas.push('COMO USAR O CONTEÚDO:');
  linhas.push('- Se o conteúdo for um texto, resumo ou apostila: elabore tudo EXCLUSIVAMENTE com base nele, sem inventar informações.');
  linhas.push('- Se for apenas um tema ou lista de temas (ex.: "Guerra Fria"): use conhecimento escolar correto, consolidado e verificável sobre esses temas.');
  linhas.push('- Distribua os itens entre os diferentes assuntos do conteúdo, sem concentrar tudo em um só tema e sem ignorar tópicos.');
  if (p.topicosFoco.length) {
    linhas.push('- Neste lote, priorize estes assuntos: ' + p.topicosFoco.join('; ') + '.');
  }
  if (p.evitar.length) {
    linhas.push('- NÃO repita nem reformule estes itens já criados na sessão:');
    p.evitar.forEach(function (q) { linhas.push('    • ' + q); });
  }
  linhas.push('');
  linhas.push('NÍVEIS (siga exatamente esta ordem, um item por linha):');
  linhas.push(listaNiveis);
  linhas.push('A dificuldade deve ser real:');
  linhas.push('- Fácil: reconhecer definições, fatos e ideias centrais.');
  linhas.push('- Média: relacionar conceitos, explicar causas e consequências, aplicar em situação simples.');
  linhas.push('- Difícil: exigir interpretação, comparação, análise de situação-problema ou aplicação em contexto novo (nível vestibular/ENEM).');
  linhas.push('');
  linhas.push('CADA ITEM DEVE TER:');
  linhas.push('- "assunto": o tópico específico (curto, ex.: "Corrida armamentista").');
  linhas.push('- "explicacao": explicação didática do assunto, de 2 a 4 frases, ensinando o conteúdo de verdade (sem entregar a resposta).');
  linhas.push('- "conceito": o conceito necessário para responder, em 1 a 3 frases objetivas.');
  if (ehQuiz) {
    linhas.push('- "pergunta": enunciado claro e completo.');
    linhas.push('- "alternativas": exatamente 5 textos, SEM letras no início (não escreva "A)"). Apenas uma correta. As incorretas devem ser plausíveis, do mesmo tamanho aproximado e do mesmo tema, evitando respostas óbvias, "todas as anteriores" ou "nenhuma das anteriores".');
    linhas.push('- "correta": a letra (A a E) da alternativa correta, considerando a ordem da lista.');
    linhas.push('- "justificativa": por que a alternativa correta está certa e por que as principais erradas estão erradas, SEM citar letras (cite o conteúdo).');
    linhas.push('- "revisao": um resumo para fixação do conceito, útil para quem errou (2 a 3 frases).');
  } else {
    linhas.push('- "frente": a pergunta ou desafio do cartão.');
    linhas.push('- "verso": a resposta correta, completa e direta (1 a 3 frases).');
    linhas.push('- "revisao": um resumo para fixação do conceito, útil para quem errou (2 a 3 frases).');
  }
  linhas.push('- "nivel": o nível indicado acima para aquele item.');
  if (p.pedirTopicos) {
    linhas.push('');
    linhas.push('Inclua também "topicos": a lista (3 a 10 itens) dos principais assuntos do conteúdo, na ordem em que devem ser estudados.');
  }
  linhas.push('');
  linhas.push('Escreva tudo em português brasileiro correto. Responda somente com o JSON pedido.');
  return linhas.join('\n');
}

function schemaQuiz_(comTopicos) {
  var item = {
    type: 'OBJECT',
    properties: {
      nivel: { type: 'STRING', enum: CONFIG.NIVEIS },
      assunto: { type: 'STRING' },
      explicacao: { type: 'STRING' },
      conceito: { type: 'STRING' },
      pergunta: { type: 'STRING' },
      alternativas: { type: 'ARRAY', items: { type: 'STRING' }, minItems: 5, maxItems: 5 },
      correta: { type: 'STRING', enum: CONFIG.LETRAS },
      justificativa: { type: 'STRING' },
      revisao: { type: 'STRING' }
    },
    required: ['nivel', 'assunto', 'explicacao', 'conceito', 'pergunta', 'alternativas', 'correta', 'justificativa', 'revisao'],
    propertyOrdering: ['nivel', 'assunto', 'explicacao', 'conceito', 'pergunta', 'alternativas', 'correta', 'justificativa', 'revisao']
  };
  return schemaRaiz_(item, comTopicos);
}

function schemaFlashcards_(comTopicos) {
  var item = {
    type: 'OBJECT',
    properties: {
      nivel: { type: 'STRING', enum: CONFIG.NIVEIS },
      assunto: { type: 'STRING' },
      explicacao: { type: 'STRING' },
      conceito: { type: 'STRING' },
      frente: { type: 'STRING' },
      verso: { type: 'STRING' },
      revisao: { type: 'STRING' }
    },
    required: ['nivel', 'assunto', 'explicacao', 'conceito', 'frente', 'verso', 'revisao'],
    propertyOrdering: ['nivel', 'assunto', 'explicacao', 'conceito', 'frente', 'verso', 'revisao']
  };
  return schemaRaiz_(item, comTopicos);
}

function schemaRaiz_(item, comTopicos) {
  var raiz = {
    type: 'OBJECT',
    properties: { questoes: { type: 'ARRAY', items: item } },
    required: ['questoes'],
    propertyOrdering: ['questoes']
  };
  if (comTopicos) {
    raiz.properties.topicos = { type: 'ARRAY', items: { type: 'STRING' } };
    raiz.required = ['topicos', 'questoes'];
    raiz.propertyOrdering = ['topicos', 'questoes'];
  }
  return raiz;
}

/* ========================= CHAMADA AO GEMINI ========================= */

function chamarGemini_(prompt, schema) {
  var props = PropertiesService.getScriptProperties();
  var chave = String(props.getProperty('GEMINI_API_KEY') || '').trim();
  if (!chave) {
    throw erro_('SEM_CHAVE', 'O site ainda não está configurado: falta a chave GEMINI_API_KEY nas Propriedades do script (avise o administrador).');
  }

  var tentativa = tentarModelos_(obterModelos_(), chave, prompt, schema);
  if (tentativa.ok) return tentativa;

  // Se todos os modelos sumiram (descontinuados), descobre automaticamente os disponíveis.
  if (tentativa.todosIndisponiveis) {
    var descobertos = descobrirModelos_(chave);
    if (descobertos.length) {
      CacheService.getScriptCache().put('modelos_descobertos', JSON.stringify(descobertos), 21600);
      tentativa = tentarModelos_(descobertos, chave, prompt, schema);
      if (tentativa.ok) return tentativa;
    }
  }
  throw tentativa.erro || erro_('IA_INDISPONIVEL', 'A IA não respondeu. Tente novamente em instantes.');
}

function tentarModelos_(modelos, chave, prompt, schema) {
  var ultimoErro = null;
  var todosIndisponiveis = true;

  for (var m = 0; m < modelos.length; m++) {
    var modelo = modelos[m];
    var comThinking = true;
    for (var t = 0; t < 3; t++) {
      var r = requisitar_(modelo, chave, prompt, schema, comThinking);
      if (r.ok) return { ok: true, dados: r.dados, modelo: modelo };

      if (r.tipo === 'CHAVE') throw erro_('CHAVE_INVALIDA', 'A chave da API do Gemini configurada no site é inválida ou não tem permissão (avise o administrador).');
      if (r.tipo === 'BLOQUEADO') throw erro_('BLOQUEADO', 'A IA recusou este conteúdo. Tente reformular o texto de estudo.');
      if (r.tipo !== 'INDISPONIVEL') todosIndisponiveis = false;

      ultimoErro = r;
      if (r.tipo === 'THINKING' && comThinking) { comThinking = false; continue; }
      if (r.tipo === 'TEMPORARIO' && t === 0) { Utilities.sleep(1500); continue; }
      if (r.tipo === 'JSON' && t === 0) { continue; }
      break; // INDISPONIVEL, COTA ou outro: tenta o próximo modelo
    }
  }

  var erro;
  if (ultimoErro && ultimoErro.tipo === 'COTA') {
    erro = erro_('COTA', 'O limite gratuito de uso da IA foi atingido no momento. Aguarde alguns minutos e tente de novo.');
  } else if (ultimoErro && ultimoErro.tipo === 'INDISPONIVEL') {
    erro = erro_('MODELO', 'Nenhum modelo do Gemini disponível respondeu (' + ultimoErro.detalhe + ').');
  } else {
    erro = erro_('IA_INDISPONIVEL', 'A IA não conseguiu responder agora' +
      (ultimoErro && ultimoErro.detalhe ? ' (' + ultimoErro.detalhe + ')' : '') + '. Tente novamente.');
  }
  return { ok: false, erro: erro, todosIndisponiveis: todosIndisponiveis };
}

function requisitar_(modelo, chave, prompt, schema, comThinking) {
  var generationConfig = {
    responseMimeType: 'application/json',
    responseSchema: schema,
    temperature: 0.8,
    maxOutputTokens: 8192
  };
  if (comThinking) {
    if (/^gemini-[3-9]/.test(modelo)) generationConfig.thinkingConfig = { thinkingLevel: 'low' };
    else if (/^gemini-2\.5-flash/.test(modelo)) generationConfig.thinkingConfig = { thinkingBudget: 0 };
  }
  var corpo = {
    contents: [{ role: 'user', parts: [{ text: prompt }] }],
    generationConfig: generationConfig
  };

  var resp;
  try {
    resp = UrlFetchApp.fetch(CONFIG.API_BASE + 'models/' + encodeURIComponent(modelo) + ':generateContent', {
      method: 'post',
      contentType: 'application/json',
      headers: { 'x-goog-api-key': chave },
      payload: JSON.stringify(corpo),
      muteHttpExceptions: true
    });
  } catch (e) {
    return { ok: false, tipo: 'TEMPORARIO', detalhe: 'falha de rede: ' + e.message };
  }

  var codigo = resp.getResponseCode();
  var texto = resp.getContentText();
  var json = null;
  try { json = JSON.parse(texto); } catch (e) { /* corpo não-JSON */ }
  var msgApi = (json && json.error && json.error.message) ? String(json.error.message) : '';
  var detalhe = modelo + ' ' + codigo + (msgApi ? ': ' + msgApi.slice(0, 160) : '');

  if (codigo === 200) {
    if (json && json.promptFeedback && json.promptFeedback.blockReason) return { ok: false, tipo: 'BLOQUEADO', detalhe: detalhe };
    var cand = json && json.candidates && json.candidates[0];
    if (!cand) return { ok: false, tipo: 'TEMPORARIO', detalhe: modelo + ': resposta vazia' };
    if (cand.finishReason === 'SAFETY' || cand.finishReason === 'PROHIBITED_CONTENT') {
      return { ok: false, tipo: 'BLOQUEADO', detalhe: detalhe };
    }
    var partes = (cand.content && cand.content.parts) || [];
    var saida = partes.filter(function (pt) { return pt && pt.text && !pt.thought; })
      .map(function (pt) { return pt.text; }).join('');
    var dados = extrairJson_(saida);
    if (!dados) return { ok: false, tipo: 'JSON', detalhe: modelo + ': JSON inválido' + (cand.finishReason ? ' (' + cand.finishReason + ')' : '') };
    return { ok: true, dados: dados };
  }

  var msgMin = msgApi.toLowerCase();
  if (codigo === 401 || codigo === 403 || /api key|api_key|permission/.test(msgMin) && codigo === 400) {
    return { ok: false, tipo: 'CHAVE', detalhe: detalhe };
  }
  if (codigo === 404 || /no longer available|not found|is not supported|deprecated/.test(msgMin)) {
    return { ok: false, tipo: 'INDISPONIVEL', detalhe: detalhe };
  }
  if (codigo === 400 && /thinking/.test(msgMin)) return { ok: false, tipo: 'THINKING', detalhe: detalhe };
  if (codigo === 429) return { ok: false, tipo: 'COTA', detalhe: detalhe };
  if (codigo >= 500) return { ok: false, tipo: 'TEMPORARIO', detalhe: detalhe };
  return { ok: false, tipo: 'OUTRO', detalhe: detalhe };
}

function obterModelos_() {
  var props = PropertiesService.getScriptProperties();
  var definidos = String(props.getProperty('MODELOS') || '').split(',')
    .map(function (s) { return s.trim(); }).filter(function (s) { return s; });
  if (definidos.length) return definidos;
  var cache = CacheService.getScriptCache().get('modelos_descobertos');
  if (cache) {
    try { var lista = JSON.parse(cache); if (lista && lista.length) return lista; } catch (e) { }
  }
  return CONFIG.MODELOS_PADRAO.slice();
}

/** Consulta a API e escolhe automaticamente os modelos "flash" de texto disponíveis. */
function descobrirModelos_(chave) {
  try {
    var resp = UrlFetchApp.fetch(CONFIG.API_BASE + 'models?pageSize=200', {
      method: 'get', headers: { 'x-goog-api-key': chave }, muteHttpExceptions: true
    });
    if (resp.getResponseCode() !== 200) return [];
    var modelos = (JSON.parse(resp.getContentText()).models || [])
      .filter(function (m) {
        var nome = String(m.name || '');
        return (m.supportedGenerationMethods || []).indexOf('generateContent') !== -1 &&
          /gemini/.test(nome) && /flash/.test(nome) &&
          !/(image|tts|live|audio|embedding|transcribe|robotics|omni|translate|lite)/.test(nome);
      })
      .map(function (m) { return String(m.name).replace(/^models\//, ''); });
    var versao = function (n) { var v = n.match(/gemini-(\d+(?:\.\d+)?)/); return v ? parseFloat(v[1]) : 0; };
    modelos.sort(function (a, b) {
      var pa = /preview|exp/.test(a) ? 1 : 0, pb = /preview|exp/.test(b) ? 1 : 0;
      if (pa !== pb) return pa - pb;
      return versao(b) - versao(a);
    });
    return modelos.slice(0, 5);
  } catch (e) {
    return [];
  }
}

/* ========================== NORMALIZAÇÃO ========================== */

function extrairJson_(texto) {
  if (!texto) return null;
  var t = String(texto).trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim();
  try { return JSON.parse(t); } catch (e) { }
  var ini = t.indexOf('{'), fim = t.lastIndexOf('}');
  if (ini !== -1 && fim > ini) {
    try { return JSON.parse(t.slice(ini, fim + 1)); } catch (e) { }
  }
  return null;
}

function normalizarItens_(dados, p) {
  var brutos = (dados && Array.isArray(dados.questoes)) ? dados.questoes : (Array.isArray(dados) ? dados : []);
  var itens = [];
  for (var i = 0; i < brutos.length && itens.length < p.niveis.length; i++) {
    var b = brutos[i] || {};
    var nivel = p.niveis[itens.length]; // a ordem de dificuldade é garantida pelo servidor
    var base = {
      nivel: nivel,
      assunto: limpar_(b.assunto, 120) || 'Conteúdo estudado',
      explicacao: limpar_(b.explicacao, 1500),
      conceito: limpar_(b.conceito, 1000),
      revisao: limpar_(b.revisao, 1200)
    };
    if (!base.explicacao || !base.conceito) continue;

    if (p.formato === 'flashcards') {
      var frente = limpar_(b.frente, 800), verso = limpar_(b.verso, 1200);
      if (!frente || !verso) continue;
      base.frente = frente;
      base.verso = verso;
      if (!base.revisao) base.revisao = verso;
      itens.push(base);
      continue;
    }

    var pergunta = limpar_(b.pergunta, 1200);
    var alts = Array.isArray(b.alternativas) ? b.alternativas.map(function (a) {
      return limpar_(String(a == null ? '' : a).replace(/^\s*\(?[A-Ea-e]\s*[\)\.\-:–]\s+/, ''), 500);
    }) : [];
    var correta = String(b.correta || '').trim().toUpperCase().charAt(0);
    var idxCorreta = CONFIG.LETRAS.indexOf(correta);
    if (!pergunta || alts.length !== 5 || alts.some(function (a) { return !a; }) || idxCorreta === -1) continue;
    var unicas = {};
    alts.forEach(function (a) { unicas[a.toLowerCase()] = 1; });
    if (Object.keys(unicas).length !== 5) continue;

    // Embaralha as alternativas para a resposta certa não cair sempre na mesma letra.
    var ordem = [0, 1, 2, 3, 4];
    for (var k = ordem.length - 1; k > 0; k--) {
      var j = Math.floor(Math.random() * (k + 1));
      var tmp = ordem[k]; ordem[k] = ordem[j]; ordem[j] = tmp;
    }
    base.pergunta = pergunta;
    base.alternativas = ordem.map(function (o) { return alts[o]; });
    base.correta = CONFIG.LETRAS[ordem.indexOf(idxCorreta)];
    base.justificativa = limpar_(b.justificativa, 2000) || base.conceito;
    if (!base.revisao) base.revisao = base.conceito;
    itens.push(base);
  }
  return itens;
}

function limpar_(valor, max) {
  if (valor == null) return '';
  var s = String(valor).replace(/\r\n?/g, '\n').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
  return s.length > max ? s.slice(0, max - 1) + '…' : s;
}

function erro_(codigo, mensagem) {
  var e = new Error(mensagem);
  e.codigo = codigo;
  return e;
}

/* ===================== FERRAMENTA DO ADMINISTRADOR ===================== */

/** Execute no editor para conferir se a chave e os modelos estão funcionando. */
function diagnostico() {
  var chave = String(PropertiesService.getScriptProperties().getProperty('GEMINI_API_KEY') || '').trim();
  if (!chave) { console.log('❌ Falta a propriedade GEMINI_API_KEY nas Propriedades do script.'); return; }
  console.log('Chave encontrada (termina em ...' + chave.slice(-4) + ').');
  console.log('Modelos disponíveis detectados: ' + (descobrirModelos_(chave).join(', ') || '(nenhum — verifique a chave)'));
  var r = gerarLote({ conteudo: 'Guerra Fria', formato: 'quiz', niveis: ['Fácil'], lote: 1, totalLotes: 1, totalQuestoes: 1 });
  if (r.ok) {
    console.log('✅ Tudo certo! Modelo usado: ' + r.modelo);
    console.log('Exemplo: ' + r.itens[0].pergunta);
  } else {
    console.log('❌ ' + r.codigo + ': ' + r.erro);
  }
}
