// Felipe Macedo (SDR): telefone, dedupe, assinatura, opt-out, roteiro sem IA, IA simulada, disparo com aprovação.
import fs from 'node:fs';
import crypto from 'node:crypto';
process.env.DATA_DIR = './data/vendas-test';
process.env.DRY_RUN = 'false';
process.env.WHATSAPP_TOKEN = 'wt'; process.env.WHATSAPP_PHONE_ID = 'PH1'; process.env.WHATSAPP_APP_SECRET = 'segredo-teste'; process.env.WHATSAPP_VERIFY_TOKEN = 'vt'; process.env.WHATSAPP_TEMPLATE = 'boas_vindas';
process.env.META_PAGE_ACCESS_TOKEN = 'pt';
process.env.VENDAS_MAX_DISPAROS_DIA = '3';
process.env.RESEND_API_KEY = 're_teste'; process.env.VENDAS_EMAIL_FROM = 'Felipe <felipe@disco.test>'; process.env.PUBLIC_URL = 'https://app.test'; process.env.RESEND_WEBHOOK_SECRET = 'whsec_' + Buffer.from('segredo-svix').toString('base64');
fs.rmSync('./data/vendas-test', { recursive: true, force: true });
let fails = 0; const ok = (c, m) => { console.log(c ? 'ok   ' : 'FALHA', m); if (!c) fails++; };
const enviados = []; const emails = []; let passoIA = 0; let iaModo = 'off'; const crm = []; const iaReqs = [];
// o prompt vai em blocos (parte fixa com cache + parte variável)
const sysTxt = (b) => (typeof b.system === 'string' ? b.system : (b.system || []).map((x) => x.text).join('\n'));
globalThis.fetch = async (url, opts = {}) => {
  const u = String(url); const j = (o) => new Response(JSON.stringify(o), { status: 200, headers: { 'content-type': 'application/json' } });
  if (u === 'https://api.resend.com/emails') { emails.push(JSON.parse(opts.body)); return j({ id: 'em' + emails.length }); }
  if (u.startsWith('https://crm.test')) { crm.push({ body: JSON.parse(opts.body), key: opts.headers?.['x-hook-key'] }); return j({ ok: true }); }
  if (u.includes('api.anthropic.com') && iaModo === 'produto') {
    const body = JSON.parse(opts.body); iaReqs.push(body);
    const base = { id: 'm', type: 'message', role: 'assistant', model: 'x', usage: { input_tokens: 1, output_tokens: 1 } };
    if (iaReqs.length % 2 === 1) return j({ ...base, stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 'tp' + iaReqs.length, name: 'atualizar_lead', input: { produto: 'disco-tech', necessidade: 'sistema interno', status: 'em_conversa' } }] });
    return j({ ...base, stop_reason: 'end_turn', content: [{ type: 'text', text: 'Entendi! Que problema você quer resolver com o sistema?' }] });
  }
  if (u.includes('graph.facebook.com') && /\/messages(\?|$)/.test(u)) { const b = JSON.parse(opts.body); b.__url = u; if (b.status === 'read') return j({ success: true }); enviados.push(b); if (b.recipient?.comment_id) return j({ recipient_id: 'IGSID-REAL', message_id: 'mid.c' + enviados.length }); return j({ messages: [{ id: 'wamid.' + enviados.length }] }); }
  if (/graph\.facebook\.com\/v[\d.]+\/me\?/.test(u)) return j({ id: 'PG1', name: 'Disco', instagram_business_account: { id: 'IG1', username: 'bydiscomidia' } });
  if (u.includes('api.anthropic.com')) {
    const base = { id: 'm', type: 'message', role: 'assistant', model: 'x', usage: { input_tokens: 1, output_tokens: 1 } };
    if (iaModo === 'credito') return new Response(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: 'Your credit balance is too low' } }), { status: 400, headers: { 'content-type': 'application/json' } });
    passoIA++;
    if (passoIA % 2 === 1) return j({ ...base, stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 't' + passoIA, name: 'atualizar_lead', input: { necessidade: 'loja virtual', prazo: 'este mês', score: 72, status: 'qualificado', resumo: 'Quer loja virtual este mês.' } }] });
    return j({ ...base, stop_reason: 'end_turn', content: [{ type: 'text', text: 'Perfeito! Vou pedir para a equipe te chamar ainda hoje.' }] });
  }
  return j({});
};
const v = await import('../src/vendas.js'); const wa = await import('../src/platforms/whatsapp.js');
const { config } = await import('../src/config.js'); const { store } = await import('../src/store.js');
await store.init();

ok(v.normalizarTelefone('(81) 99999-1234') === '5581999991234' && v.normalizarTelefone('+55 81 3333-1234') === '558133331234' && v.normalizarTelefone('123') === null, 'telefone BR é normalizado');
const a = v.addLead({ nome: 'Ana Souza', telefone: '81 99999-1234', origem: 'meta_lead_ads', consentimento: true }); const b = v.addLead({ telefone: '5581999991234', email: 'ana@x.com', consentimento: true });
ok(a.lead && b.duplicado && b.lead.id === a.lead.id && b.lead.email === 'ana@x.com', 'mesmo telefone não duplica e completa os dados');

// webhook: assinatura e verificação
const raw = Buffer.from('{"a":1}'); const sig = 'sha256=' + crypto.createHmac('sha256', 'segredo-teste').update(raw).digest('hex');
ok(wa.assinaturaValida(raw, sig) && !wa.assinaturaValida(raw, 'sha256=00') && !wa.assinaturaValida(raw, undefined), 'assinatura do webhook é conferida');
ok(wa.verificarChallenge({ 'hub.mode': 'subscribe', 'hub.verify_token': 'vt', 'hub.challenge': '42' }) === '42' && wa.verificarChallenge({ 'hub.mode': 'subscribe', 'hub.verify_token': 'x', 'hub.challenge': '42' }) === null, 'verificação do webhook exige o token');
const ms = wa.extrairMensagens({ entry: [{ changes: [{ value: { contacts: [{ wa_id: '5581999991234', profile: { name: 'Ana' } }], messages: [{ id: 'w1', from: '5581999991234', type: 'text', text: { body: 'oi' }, timestamp: '1700000000' }] } }] }] });
ok(ms.length === 1 && ms[0].texto === 'oi' && ms[0].nome === 'Ana', 'mensagem recebida é extraída do payload');

// primeiro contato por template (só com consentimento) + limite diário
const r1 = await v.contatarAgora(a.lead.id);
ok(r1.ok && enviados.at(-1).type === 'template' && enviados.at(-1).template.name === 'boas_vindas' && a.lead.status === 'contatado', 'primeiro contato usa template aprovado');
const semC = v.addLead({ nome: 'Sem', telefone: '81988887777', origem: 'crm' }).lead;
ok((await v.contatarAgora(semC.id)).error?.includes('consentimento'), 'lead sem consentimento nunca recebe mensagem');

// resposta sem IA → roteiro de perguntas até qualificar
config.anthropicKey = '';
await v.receberMensagem({ id: 'w1', de: '5581999991234', nome: 'Ana', texto: 'oi, vi o anúncio' });
ok(/assistente virtual/.test(enviados.at(-1).text.body) && a.lead.status === 'em_conversa', 'roteiro: apresenta-se como assistente virtual e faz a 1ª pergunta');
const n0 = enviados.length;
await v.receberMensagem({ id: 'w1', de: '5581999991234', texto: 'oi, vi o anúncio' });
ok(enviados.length === n0, 'mensagem repetida (mesmo id) é ignorada');
await v.receberMensagem({ id: 'w2', de: '5581999991234', texto: 'preciso de loja virtual' });
await v.receberMensagem({ id: 'w3', de: '5581999991234', texto: 'este mês' });
await v.receberMensagem({ id: 'w4', de: '5581999991234', texto: 'eu decido' });
ok(a.lead.status === 'qualificado' && a.lead.score >= 60 && /loja virtual/.test(a.lead.resumo), 'roteiro: ao fim das perguntas o lead fica qualificado com resumo');

// humano assumiu: o Felipe só registra
v.definirHumano(a.lead.id, true, 'adm'); const n1 = enviados.length;
await v.receberMensagem({ id: 'w5', de: '5581999991234', texto: 'e o preço?' });
ok(enviados.length === n1 && a.lead.mensagens.at(-1).texto === 'e o preço?', 'com humano na conversa o Felipe não responde');

// IA simulada
const c2 = v.addLead({ nome: 'Caio', telefone: '81977776666', origem: 'meta_lead_ads', consentimento: true }).lead;
config.anthropicKey = 'sk-ant-teste'; iaModo = 'ok';
await v.receberMensagem({ id: 'w6', de: '5581977776666', texto: 'Quero uma loja virtual ainda este mês' });
ok(c2.status === 'qualificado' && c2.score === 72 && /equipe/.test(enviados.at(-1).text.body), 'IA: registra a qualificação com a ferramenta e responde');

// IA sem crédito → cai no roteiro
const { iaStatus } = await import('../src/agent.js'); iaStatus.erro = ''; iaModo = 'credito';
const c3 = v.addLead({ nome: 'Duda', telefone: '81966665555', origem: 'meta_lead_ads', consentimento: true }).lead;
await v.receberMensagem({ id: 'w7', de: '5581966665555', texto: 'olá' });
ok(/assistente virtual/.test(enviados.at(-1).text.body), 'IA sem crédito: usa o roteiro de reserva');
config.anthropicKey = '';

// opt-out
await v.receberMensagem({ id: 'w8', de: '5581966665555', texto: 'PARAR' });
ok(c3.status === 'optout' && (await v.contatarAgora(c3.id)).error, 'PARAR encerra e bloqueia novos envios');

// importação CRM + disparo com aprovação e teto diário
const csv = 'nome,celular\nA,81911110001\nB,81911110002\nC,81911110003\nD,abc\n';
const imp = v.importarCsv('disco', csv, { consentimento: true });
ok(imp.novos === 3 && imp.invalidos === 1, 'CSV do CRM importa válidos e recusa inválidos');
const d = v.proporDisparo({ cliente: 'disco', filtro: { origem: 'crm' }, by: 'u' }).disparo;
ok(d && d.ids.length === 3 && d.estado === 'pendente', 'disparo nasce pendente (precisa de aprovação)');
const nA = enviados.length; await v.tick(); ok(enviados.length === nA, 'disparo pendente não envia nada');
v.salvarConfig('disco', { ativo: true, horario_inicio: 0, horario_fim: 24 });
v.decidirDisparo(d.id, true, 'adm');
const t0 = enviados.length; await v.tick();
const hojeN = enviados.slice(t0).filter((x) => x.type === 'template').length;
ok(hojeN >= 1 && hojeN <= 3, `disparo aprovado envia respeitando o teto diário (${hojeN})`);
ok(v.limiteDisparosRestante() === 0 || hojeN < 3, 'contador diário é atualizado');

// Instagram / Messenger (DM)
const dmx = await import('../src/platforms/metaDm.js');
const igMsgs = dmx.extrairMensagens({ object: 'instagram', entry: [{ id: 'IGPAGE', messaging: [{ sender: { id: 'IGSID1' }, message: { mid: 'm1', text: 'Oi, quero saber da loja' }, timestamp: Date.now() }, { sender: { id: 'IGPAGE' }, message: { mid: 'm2', text: 'eco', is_echo: true } }] }] });
ok(igMsgs.length === 1 && igMsgs[0].canal === 'instagram' && igMsgs[0].de === 'IGSID1', 'DM do Instagram é extraída e ecos são ignorados');
ok(dmx.extrairMensagens({ object: 'page', entry: [{ id: 'P', messaging: [{ sender: { id: 'PSID9' }, message: { mid: 'm3', text: 'olá' } }] }] })[0]?.canal === 'facebook', 'DM do Messenger vira canal facebook');
config.anthropicKey = '';
const nIg = enviados.length;
await v.receberMensagem(igMsgs[0]);
const ig = v.listarLeads().find((l) => l.canal === 'instagram');
ok(ig && ig.status === 'em_conversa' && enviados.length === nIg + 1 && enviados.at(-1).recipient?.id === 'IGSID1' && enviados.at(-1).__url.includes('/PG1/messages'), 'Felipe responde DM do Instagram pela API de mensagens da página');
await v.receberMensagem({ canal: 'facebook', id: 'm9', de: 'PSID9', texto: 'PARAR' });
ok(v.listarLeads().find((l) => l.canal === 'facebook').status === 'optout', 'PARAR também vale no Messenger');
ok(/comentou/.test((await v.contatarAgora(ig.id)).error || ''), 'não existe primeiro contato ativo por DM sem comentário');
// Base de conhecimento por produto
const pf = v.getConfig('operizy');
ok(pf.produtos.length === 1 && pf.produtos_origem === 'base' && pf.produtos[0].faq.some((f) => /teste/i.test(f.p)), 'cada cliente já vem com a base de produtos padrão');
ok(v.getConfig('disco').produtos.length === 3 && v.getConfig('michie-farfan').produtos.length === 0, 'Disco tem 3 produtos; cliente sem cadastro fica sem base');
ok(v.acharProduto('disco', 'Campanha TRÁFEGO advocacia nov')?.id === 'disco-midia' && v.acharProduto('disco', 'Disco Tech')?.id === 'disco-tech' && !v.acharProduto('disco', 'xyz'), 'produto é reconhecido por nome, id ou palavra-chave (com ou sem acento)');
const imp2 = v.importarCsv('operizy', 'nome,whatsapp,produto,crm_id,cidade\nMestre Zé,81955550001,Operizy,CRM-77,Recife\n', { consentimento: true });
const ze = v.listarLeads({ cliente: 'operizy' }).find((l) => l.nome === 'Mestre Zé');
ok(imp2.novos === 1 && ze.produto === 'operizy' && ze.crm_id === 'CRM-77', 'lista do CRM traz produto e id do CRM (coluna "cidade" não vira id)');
const gen = v.receberLeadGenerico({ cliente: 'disco', nome: 'Bia', telefone: '81944440001', campanha: 'Leads conteúdo instagram', crm_id: 'X1' });
const bia = v.listarLeads({ cliente: 'disco' }).find((l) => l.nome === 'Bia');
ok(gen.novos === 1 && bia.produto === 'disco-criativo' && v.viewLead(bia).produto_nome === 'Disco Criativo', 'lead de campanha recebe o produto pela campanha');
ok(v.salvarConfig('lumiere', { produtos: [{ nome: 'Lentes de contato', perguntas: ['Já usa lentes?'] }] }).config.produtos[0].id === 'lentes-de-contato' && v.getConfig('lumiere').produtos_origem === 'painel', 'painel substitui a base de produtos');
ok(v.salvarConfig('lumiere', { produtos: [{ resumo: 'sem nome' }] }).error && v.salvarConfig('lumiere', { produtos: null }).config.produtos.length === 3, 'produto sem nome é recusado e null volta à base');
// IA: catálogo → descobre o produto → recebe a ficha completa
config.anthropicKey = 'sk-ant-teste'; iaStatus.erro = ''; iaModo = 'produto';
const tec = v.addLead({ cliente: 'disco', nome: 'Rui', telefone: '81933330001', origem: 'meta_lead_ads', consentimento: true }).lead;
await v.receberMensagem({ id: 'w20', de: '5581933330001', texto: 'Preciso de um sistema para minha empresa' });
ok(/Catálogo/.test(sysTxt(iaReqs[0])) && /disco-tech/.test(sysTxt(iaReqs[0])) && iaReqs[0].tools[0].input_schema.properties.produto.enum.includes('disco-mida') === false, 'sem produto definido o Felipe recebe o catálogo');
ok(tec.produto === 'disco-tech' && /Ficha do produto[\s\S]*Disco Tech/.test(JSON.stringify(iaReqs[1].messages)), 'ao identificar o produto, a ficha completa volta para a IA');
await v.receberMensagem({ id: 'w21', de: '5581933330001', texto: 'É para controlar pedidos' });
ok(/### Disco Tech/.test(sysTxt(iaReqs[2])) && !/### Disco Mídia/.test(sysTxt(iaReqs[2])), 'com produto conhecido, a conversa usa só a ficha dele');
config.anthropicKey = ''; iaModo = 'off';
// Roteiro sem IA usa as perguntas do produto
const zeMsg = v.addLead({ cliente: 'operizy', nome: 'Ana Loja', telefone: '81922220001', produto: 'Operizy', origem: 'crm', consentimento: true }).lead;
await v.receberMensagem({ id: 'w22', de: '5581922220001', texto: 'oi' });
ok(/vende online/.test(zeMsg.mensagens.at(-1).texto), 'sem IA, o roteiro usa as perguntas do produto');
// CRM: aviso de mudança de situação
config.vendas.crmWebhook = 'https://crm.test/hook'; config.vendas.hookKey = 'chave-crm';
const q = v.addLead({ cliente: 'disco', nome: 'Lia', telefone: '81911112222', crm_id: 'C-9', origem: 'crm', consentimento: true }).lead;
v.definirHumano(q.id, false, 'adm');
const before = crm.length;
await v.receberMensagem({ id: 'w30', de: '5581911112222', texto: 'PARAR' });
await new Promise((r) => setTimeout(r, 20));
ok(crm.length === before + 1 && crm.at(-1).body.evento === 'optout' && crm.at(-1).body.lead.crm_id === 'C-9' && crm.at(-1).key === 'chave-crm', 'CRM é avisado quando o lead muda de situação (com id do CRM e chave)');
// ---------- E-mail ativo ----------
const em = await import('../src/platforms/email.js');
ok(em.normalizarEmail('"Carla" <Carla@Exemplo.com>') === 'carla@exemplo.com' && em.normalizarEmail('sem-arroba') === null, 'e-mail é normalizado');
const ge = v.receberLeadGenerico({ cliente: 'disco', nome: 'Carla Dias', email: 'carla@exemplo.com', campanha: 'Disco Tech sistemas' });
const carla = v.listarLeads({ cliente: 'disco' }).find((l) => l.canal === 'email' && l.telefone === 'carla@exemplo.com');
ok(ge.novos === 1 && carla && carla.email === 'carla@exemplo.com' && carla.status === 'novo', 'lead sem telefone mas com e-mail vira lead de e-mail');
ok(v.addLead({ cliente: 'disco', canal: 'email', email: 'CARLA@exemplo.com', consentimento: true }).duplicado, 'mesmo e-mail não duplica');
const ne = emails.length; const rc = await v.contatarAgora(carla.id); const e1 = emails.at(-1);
ok(rc.ok && emails.length === ne + 1 && e1.to[0] === 'carla@exemplo.com' && e1.from === 'Felipe <felipe@disco.test>' && /Felipe, assistente virtual da Disco/.test(e1.text) && e1.subject.length > 3, 'primeiro contato por e-mail sai pelo Resend com apresentação do Felipe');
ok(e1.headers['List-Unsubscribe'].includes('https://app.test/hooks/email/sair?l=' + carla.id) && e1.headers['List-Unsubscribe-Post'] === 'List-Unsubscribe=One-Click' && /Descadastrar/.test(e1.html) && /sair\?l=/.test(e1.text), 'todo e-mail tem descadastro (link e cabeçalho one-click)');
ok(carla.status === 'contatado' && carla.email_assunto === e1.subject && v.painel('disco').kpis.emails_hoje >= 1, 'lead fica contatado e o contador de e-mails sobe');
const semCe = v.addLead({ cliente: 'disco', canal: 'email', email: 'semc@exemplo.com', origem: 'crm' }).lead;
ok(/consentimento/.test((await v.contatarAgora(semCe.id)).error || ''), 'e-mail sem consentimento não é enviado');
// resposta por e-mail → conversa continua (roteiro: 2ª pergunta), na mesma thread
const rec = await em.extrairRecebido({ type: 'email.received', data: { email_id: 'in1', from: 'Carla Dias <carla@exemplo.com>', subject: 'Re: ' + e1.subject, text: 'Preciso organizar os pedidos.\n\nEm ter., 1 de dez. de 2026, Felipe escreveu:\n> Olá, Carla!', message_id: '<abc@mail.test>' } });
ok(rec.de === 'carla@exemplo.com' && rec.texto === 'Preciso organizar os pedidos.' && rec.nome === 'Carla Dias' && rec.message_id === '<abc@mail.test>', 'resposta recebida: remetente, nome e texto sem a citação');
const pm = await em.extrairRecebido({ From: 'x@y.com', FromName: 'X', Subject: 'Oi', TextBody: 'tenho interesse\n> citado', MessageID: 'p1' });
ok(pm.de === 'x@y.com' && pm.texto === 'tenho interesse', 'formato Postmark também é aceito');
const ne2 = emails.length;
await v.receberMensagem({ canal: 'email', id: rec.id, de: rec.de, nome: rec.nome, texto: rec.texto, assunto: rec.assunto, message_id: rec.message_id });
const e2 = emails.at(-1);
ok(emails.length === ne2 + 1 && carla.status === 'em_conversa' && /^Re: /.test(e2.subject) && !/^Re: Re:/.test(e2.subject) && e2.headers['In-Reply-To'] === '<abc@mail.test>', 'Felipe responde por e-mail na mesma conversa (Re: e In-Reply-To)');
ok(!/assistente virtual/.test(e2.text.split('\n--\n')[0]) && carla.mensagens.filter((m) => m.de === 'lead').length === 1, 'sem IA, o roteiro continua da 2ª pergunta (não se apresenta de novo)');
// assinatura Svix do webhook da Resend
const raw2 = Buffer.from('{"type":"email.received"}'); const ts = String(Math.floor(Date.now() / 1000));
const sv = crypto.createHmac('sha256', Buffer.from('segredo-svix')).update('msg1.' + ts + '.' + raw2.toString()).digest('base64');
ok(em.assinaturaSvixValida(raw2, { 'svix-id': 'msg1', 'svix-timestamp': ts, 'svix-signature': 'v1,' + sv }) && !em.assinaturaSvixValida(raw2, { 'svix-id': 'msg1', 'svix-timestamp': ts, 'svix-signature': 'v1,AAAA' }) && !em.assinaturaSvixValida(raw2, { 'svix-id': 'msg1', 'svix-timestamp': '1000', 'svix-signature': 'v1,' + sv }), 'webhook de e-mail confere a assinatura Svix (e recusa assinatura velha)');
// descadastro
ok(v.sairEmail(carla.id, 'errado').error && carla.status !== 'optout', 'descadastro com token errado é recusado');
ok(v.sairEmail(carla.id, em.tokenSair(carla.id)).ok && carla.status === 'optout', 'link de descadastro marca "pediu para parar"');
ok((await v.contatarAgora(carla.id)).error, 'depois do descadastro o Felipe não envia mais e-mail');
// CSV só com e-mail e disparo por e-mail
const imp3 = v.importarCsv('disco', 'nome,email\nEdu,edu@exemplo.com\nFabi,fabi@exemplo.com\nRuim,nao-e-email\n', { consentimento: true });
ok(imp3.novos === 2 && imp3.invalidos === 1, 'CSV só com e-mail importa leads de e-mail');
const de = v.proporDisparo({ cliente: 'disco', canal: 'email', filtro: { origem: 'crm' }, by: 'u' }).disparo;
ok(de && de.canal === 'email' && de.ids.length === 2 && de.ids.every((id) => v.getLead(id).canal === 'email'), 'disparo por e-mail só pega leads de e-mail e nasce pendente');
const dw = v.proporDisparo({ cliente: 'disco', filtro: { origem: 'crm', status: 'novo' }, by: 'u' });
ok(!dw.disparo || dw.disparo.ids.every((id) => (v.getLead(id).canal || 'whatsapp') === 'whatsapp'), 'disparo de WhatsApp não inclui leads de e-mail');
// lead de WhatsApp com e-mail → "Enviar e-mail" cria o lead de e-mail da mesma pessoa
const wl = v.addLead({ cliente: 'disco', nome: 'Gil', telefone: '81900001111', email: 'gil@exemplo.com', produto: 'Disco Tech', consentimento: true }).lead;
const rg = await v.contatarPorEmail(wl.id);
ok(rg.lead && rg.lead.canal === 'email' && rg.lead.produto === 'disco-tech' && emails.at(-1).to[0] === 'gil@exemplo.com' && /Disco Tech/.test(emails.at(-1).subject), 'lead de WhatsApp com e-mail pode ser abordado por e-mail (pelo produto)');

// ---------- Comentários (resposta privada no Instagram/Facebook) ----------
const cIg = dmx.extrairComentarios({ object: 'instagram', entry: [{ id: 'IG1', time: Math.floor(Date.now() / 1000), changes: [{ field: 'comments', value: { id: 'C1', text: 'Quero saber o preço!', from: { id: 'IGSID-C', username: 'joana' }, media: { id: 'MED1' } } }, { field: 'comments', value: { id: 'C2', text: 'obrigado', from: { id: 'IG1', username: 'disco' } } }] }] });
const cFb = dmx.extrairComentarios({ object: 'page', entry: [{ id: 'PG1', changes: [{ field: 'feed', value: { item: 'comment', verb: 'add', comment_id: 'P_1', from: { id: 'U9', name: 'Rafa Lima' }, message: 'tenho interesse', post_id: 'PG1_5', created_time: Math.floor(Date.now() / 1000) } }, { field: 'feed', value: { item: 'reaction', verb: 'add', from: { id: 'U8' } } }] }] });
ok(cIg.length === 1 && cIg[0].comment_id === 'C1' && cIg[0].nome === '@joana' && cFb.length === 1 && cFb[0].autor_id === 'U9' && cFb[0].canal === 'facebook', 'comentários são extraídos (ignora os da própria conta e reações)');
config.vendas.clientePadrao = 'disco';
v.salvarConfig('disco', { comentarios: 'desligado' });
ok((await v.receberComentario(cIg[0])).ignorado, 'com comentários desligados o Felipe não aborda');
ok(v.salvarConfig('disco', { comentarios: 'qualquer' }).error, 'modo de comentários inválido é recusado');
v.salvarConfig('disco', { comentarios: 'palavras', comentarios_palavras: ['preço', 'interesse'] });
ok((await v.receberComentario({ ...cIg[0], comment_id: 'C9', texto: 'que lindo' })).ignorado === 'sem palavra-chave', 'sem palavra-chave o comentário é ignorado');
const nc = enviados.length; const rcm = await v.receberComentario(cIg[0]); const jo = rcm.lead;
if (jo && !jo.comentario.respondido) await v.responderComentario(jo); // fora do horário o tick responde depois
const priv = enviados.slice(nc).find((x) => x.recipient?.comment_id === 'C1');
ok(priv && priv.__url.includes('/PG1/messages') && /Felipe, assistente virtual da Disco/.test(priv.message.text) && /Vi seu comentário/.test(priv.message.text), 'comentário com palavra-chave recebe resposta privada no Direct');
ok(jo.telefone === 'IGSID-REAL' && jo.status === 'contatado' && jo.origem === 'comentario' && jo.comentario.respondido, 'lead guarda o id da conversa devolvido pela Meta');
ok((await v.receberComentario(cIg[0])).duplicado, 'o mesmo comentário não gera duas mensagens');
const nc2 = enviados.length; await v.receberComentario({ ...cIg[0], comment_id: 'C10' });
ok(enviados.length === nc2, 'quem já está em contato não recebe nova abordagem por outro comentário');
await v.receberMensagem({ canal: 'instagram', id: 'mC', de: 'IGSID-REAL', texto: 'Quero sim, é para minha loja' });
ok(jo.status === 'em_conversa' && enviados.at(-1).recipient?.id === 'IGSID-REAL', 'a resposta no Direct continua a conversa com o Felipe');
const velho = v.addLead({ cliente: 'disco', canal: 'facebook', contato_id: 'U77', nome: 'Velho', origem: 'comentario', consentimento: true }).lead;
velho.comentario = { id: 'P_old', texto: 'interesse', at: new Date(Date.now() - 8 * 86400e3).toISOString() };
ok(/expirado/.test((await v.responderComentario(velho)).error || '') && velho.status === 'sem_resposta', 'comentário com mais de 7 dias não recebe resposta privada');
v.salvarConfig('disco', { comentarios_mensagem: 'Olá {nome}! Sobre seu comentário "{comentario}": {pergunta}' });
const fb = (await v.receberComentario(cFb[0])).lead; if (fb && !fb.comentario.respondido) await v.responderComentario(fb);
ok(/^Olá Rafa! Sobre seu comentário "tenho interesse":/.test(enviados.at(-1).message?.text || ''), 'mensagem de abordagem por comentário é configurável');
console.log(fails ? `\n${fails} FALHA(S)` : '\nvendas: tudo certo');
process.exit(fails ? 1 : 0);
