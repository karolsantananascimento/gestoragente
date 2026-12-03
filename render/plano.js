// Plano de render de vídeo (JSON) que o Vítor preenche e o motor transforma em Reels.
// Fica separado para ser usado pelo servidor (validação) e pelo worker (render), sem dependências.

export const TIPOS_ELEMENTO = {
  postit: 'quadrado laranja com rótulo curto (texto)',
  etiqueta: 'pílula com texto (cor: turquesa, laranja, coral, petroleo)',
  caderno: 'caderno pautado com até 5 linhas escritas à mão (linhas)',
  planilha: 'folha de planilha quadriculada',
  calculadora: 'calculadora',
  celular: 'celular petróleo com itens na tela (itens: linha, secao, balao, notificacao, pix, carimbo)',
  medalha: 'medalha', certificado: 'certificado', kimono: 'kimono com faixa',
  caixa: 'caixa de produto com rótulo (texto)',
  alerta: 'triângulo coral de atenção',
  rabisco: 'rabisco coral desenhado por cima (riscar a bagunça)',
  check: 'lista de itens com check turquesa (itens: textos)',
};
export const TIPOS_ITEM_CELULAR = ['linha', 'secao', 'balao', 'notificacao', 'pix', 'carimbo'];
const CORES = ['turquesa', 'laranja', 'coral', 'petroleo'];

const txt = (v, max) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const num = (v, a, b) => (v === undefined || v === null || v === '' || Number.isNaN(Number(v)) ? undefined : Math.max(a, Math.min(b, Number(v))));

function normItemCelular(i, onde) {
  const tipo = String(i?.tipo || '').trim();
  if (!TIPOS_ITEM_CELULAR.includes(tipo)) return { error: `${onde}: item de celular "${tipo}" não existe. Use: ${TIPOS_ITEM_CELULAR.join(', ')}.` };
  const o = { tipo };
  if (['linha', 'secao', 'balao', 'carimbo'].includes(tipo)) { o.texto = txt(i.texto, tipo === 'carimbo' ? 10 : 28); if (!o.texto) return { error: `${onde}: "${tipo}" precisa de texto.` }; }
  if (tipo === 'linha') { if (i.tag) o.tag = txt(i.tag, 9); if (i.alerta) o.alerta = true; }
  if (tipo === 'balao') o.lado = i.lado === 'direita' ? 'direita' : 'esquerda';
  if (tipo === 'notificacao') { o.titulo = txt(i.titulo, 26); o.sub = txt(i.sub, 28); if (!o.titulo) return { error: `${onde}: notificação precisa de título.` }; }
  return { item: o };
}

function normElemento(e, onde) {
  const tipo = String(e?.tipo || '').trim();
  if (!TIPOS_ELEMENTO[tipo]) return { error: `${onde}: elemento "${tipo}" não existe. Use: ${Object.keys(TIPOS_ELEMENTO).join(', ')}.` };
  const o = { tipo, em: num(e.em, 0, 20) ?? undefined, x: num(e.x, 0, 1080), y: num(e.y, 600, 1280), rot: num(e.rot, -15, 15) };
  if (['postit', 'etiqueta', 'caixa'].includes(tipo)) { o.texto = txt(e.texto, tipo === 'etiqueta' ? 24 : 12); if (!o.texto) return { error: `${onde}: "${tipo}" precisa de texto.` }; }
  if (tipo === 'etiqueta') o.cor = CORES.includes(e.cor) ? e.cor : 'turquesa';
  if (tipo === 'caderno') o.linhas = (Array.isArray(e.linhas) ? e.linhas : []).map((l) => txt(l, 24)).filter(Boolean).slice(0, 5);
  if (tipo === 'check') { o.itens = (Array.isArray(e.itens) ? e.itens : []).map((l) => txt(l, 26)).filter(Boolean).slice(0, 4); if (!o.itens.length) return { error: `${onde}: "check" precisa de itens.` }; }
  if (tipo === 'celular') {
    const its = Array.isArray(e.itens) ? e.itens.slice(0, 6) : [];
    if (!its.length) return { error: `${onde}: o celular precisa de itens na tela.` };
    o.itens = [];
    for (const [k, i] of its.entries()) { const r = normItemCelular(i, `${onde}, item ${k + 1}`); if (r.error) return r; o.itens.push(r.item); }
  }
  for (const k of Object.keys(o)) if (o[k] === undefined) delete o[k];
  return { elemento: o };
}

// Devolve { plano } normalizado ou { error } com a explicação para o agente corrigir.
export function normalizarPlano(bruto) {
  let p = bruto;
  if (typeof p === 'string') { try { p = JSON.parse(p); } catch { return { error: 'O plano precisa ser um JSON válido.' }; } }
  if (!p || typeof p !== 'object') return { error: 'Plano vazio.' };
  const cenas = Array.isArray(p.cenas) ? p.cenas : [];
  if (cenas.length < 3 || cenas.length > 14) return { error: 'O plano precisa de 3 a 14 cenas.' };
  const out = { modelo: txt(p.modelo || 'profeflow-reel-problema-solucao', 60), cenas: [] };
  let viuVirada = false, viuCta = false;
  for (const [i, c] of cenas.entries()) {
    const onde = `Cena ${i + 1}`;
    const tipo = ['normal', 'virada', 'cta'].includes(c?.tipo) ? c.tipo : 'normal';
    const fala = txt(c?.fala, 280);
    if (!fala) return { error: `${onde}: falta a fala (locução).` };
    const cena = { tipo, fala };
    if (tipo === 'normal') {
      cena.fundo = c.fundo === 'escuro' ? 'escuro' : 'creme';
      cena.titulo = String(c.titulo ?? '').split('\n').map((l) => txt(l, 18).toUpperCase()).filter(Boolean).slice(0, 2).join('\n');
      const els = Array.isArray(c.elementos) ? c.elementos.slice(0, 5) : [];
      cena.elementos = [];
      for (const [k, e] of els.entries()) { const r = normElemento(e, `${onde}, elemento ${k + 1}`); if (r.error) return r; cena.elementos.push(r.elemento); }
      if (!cena.elementos.length) return { error: `${onde}: coloque ao menos 1 elemento visual (nada parado sem imagem).` };
      if (c.capa) cena.capa = true;
    } else if (tipo === 'virada') { viuVirada = true; }
    else {
      viuCta = true;
      cena.chamada = txt(c.chamada, 16).toUpperCase(); cena.chamada2 = txt(c.chamada2, 18).toUpperCase();
      cena.botao = txt(c.botao, 34); cena.apoio = txt(c.apoio, 40);
      if (!cena.botao) return { error: `${onde}: a cena de CTA precisa do texto do botão (ex.: "Manda LOJA no direct").` };
      if (i !== cenas.length - 1) return { error: 'A cena de CTA precisa ser a última.' };
    }
    if (/[—–]/.test(JSON.stringify(cena))) return { error: `${onde}: sem travessão (regra da marca). Use vírgula ou ponto.` };
    out.cenas.push(cena);
  }
  if (!viuCta) return { error: 'A última cena precisa ser do tipo "cta" (botão com a palavra-chave do direct).' };
  if (!viuVirada) return { error: 'Inclua uma cena do tipo "virada" (cortina petróleo com o logo) entre o problema e a solução.' };
  if (!out.cenas.some((c) => c.capa)) { const c = out.cenas.find((x) => x.tipo === 'normal'); if (c) c.capa = true; }
  return { plano: out };
}

// Guia curto para o prompt do Vítor.
export const GUIA_PLANO = `Plano de render (JSON): { "cenas": [ ... ] } com 3 a 14 cenas, nesta ordem: problema (fundo "creme"), uma cena { "tipo": "virada", "fala": "O <marca> ..." }, solução (fundo "escuro"), e por último { "tipo": "cta", "fala", "chamada", "chamada2", "botao", "apoio" }.
Cena normal: { "fundo": "creme"|"escuro", "titulo": "CAIXA ALTA COM PONTO.\\n(2ª linha opcional)", "fala": "locução da cena", "elementos": [ até 5 ] , "capa": true (opcional) }.
Elementos (x 0-1080, y 600-1280, rot -15..15 e "em" = segundos para entrar são opcionais; sem x/y o motor arruma sozinho): ${Object.entries(TIPOS_ELEMENTO).map(([k, v]) => `${k} (${v})`).join('; ')}.
Itens do celular: linha {texto, tag, alerta}, secao {texto}, balao {texto, lado}, notificacao {titulo, sub}, pix {}, carimbo {texto}.
Textos curtos: título até 18 letras por linha, post-it até 12, sem travessão.`;
