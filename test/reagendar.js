// Posts aprovados antes da rede estar conectada: ao conectar, data futura reagenda sozinho; data vencida nunca publica de surpresa.
import fs from 'node:fs';

const DIR = './data/reagendar-test';
fs.rmSync(DIR, { recursive: true, force: true });
Object.assign(process.env, { DATA_DIR: DIR, DRY_RUN: 'false', META_ACCESS_TOKEN: '', META_PAGE_ID: '', INSTAGRAM_USER_ID: '', CHAVES_SECRET: 'teste' });

let fails = 0;
const ok = (cond, msg) => { console.log(`${cond ? 'OK  ' : 'FALHA'} ${msg}`); if (!cond) fails++; };

try {
  const { store } = await import('../src/store.js');
  await store.init?.();
  const content = await import('../src/content.js');
  const { adapters } = await import('../src/platforms/social.js');
  store.addCliente({ id: 'gama', nome: 'Gama', meta_semanal: 2, padrao: false, contas: {}, marca: { nome: 'Gama', identidade: 'x', tom_de_voz: 'x', estilo_visual: 'x', estilo_comunicacao: 'x' } });

  const novo = (dias) => {
    const r = content.createItem({ cliente: 'gama', titulo: `Post ${dias}`, legenda: 'Legenda #gama', briefing_arte: 'Briefing', canais: ['instagram'], formato_midia: 'ig_feed', data_publicacao: new Date(Date.now() + dias * 86400e3).toISOString() }, 'teste');
    const it = r.item; it.arte_url = 'https://exemplo.com/a.jpg'; it.status = 'aguardando_aprovacao';
    return it;
  };
  const futuro = novo(3); const vencido = novo(3);
  await content.approveItem(futuro.id, 'adm'); await content.approveItem(vencido.id, 'adm');
  ok(futuro.canais_status.instagram.status === 'sem_integracao', 'sem conta conectada o post aprovado fica "sem integração"');
  vencido.data_publicacao = new Date(Date.now() - 86400e3).toISOString();

  // Conecta o Instagram do cliente (simulado: o adaptador passa a dizer que está configurado e a publicação é registrada).
  const publicados = [];
  adapters.instagram.configured = () => true;
  adapters.instagram.publicar = async (it) => { publicados.push(it.id); return { id: 'ext-' + it.id }; };

  const r = await content.reagendarConectados('gama');
  ok(r.find((x) => x.id === futuro.id)?.acao === 'reagendado' && futuro.status === 'agendado' && futuro.canais_status.instagram.status === 'na_fila', 'data futura: reagenda sozinho ao conectar');
  ok(vencido.canais_status.instagram.status === 'data_passou' && vencido.status === 'aprovado', 'data vencida: fica aguardando decisão');
  await content.tick();
  ok(!publicados.includes(vencido.id), 'o agendador não publica de surpresa o post vencido');

  let s = await content.scheduleItem(vencido.id, 'adm');
  ok(/já passou/.test(s.error || ''), '"Tentar agendar de novo" recusa post vencido');
  s = await content.scheduleItem(vencido.id, 'adm', { data: new Date(Date.now() + 2 * 86400e3).toISOString() });
  ok(!s.error && s.item.status === 'agendado', 'nova data reagenda o post');
  const outro = novo(3); await content.approveItem(outro.id, 'adm');
  outro.status = 'aprovado'; outro.canais_status.instagram = { status: 'data_passou' }; outro.data_publicacao = new Date(Date.now() - 86400e3).toISOString();
  s = await content.scheduleItem(outro.id, 'adm', { agora: true });
  ok(!s.error && s.item.status === 'publicado' && publicados.includes(outro.id), '"Publicar agora" publica na hora');

  // Aprovar com data vencida: recusa antes de marcar como aprovado (não fica pela metade).
  const atrasado = novo(3); atrasado.data_publicacao = new Date(Date.now() - 3600e3).toISOString();
  s = await content.approveItem(atrasado.id, 'adm');
  ok(/já passou/.test(s.error || '') && atrasado.status === 'aguardando_aprovacao', 'aprovar post com data vencida é recusado sem deixá-lo aprovado');

  // Agendador: duas rodadas ao mesmo tempo não publicam o mesmo post duas vezes.
  const lento = novo(3); await content.approveItem(lento.id, 'adm');
  lento.data_publicacao = new Date(Date.now() - 60e3).toISOString();
  let chamadas = 0;
  adapters.instagram.publicar = async () => { chamadas++; await new Promise((r) => setTimeout(r, 300)); return { id: 'x' }; };
  const [r1, r2] = await Promise.all([content.tick(), content.tick()]);
  ok(chamadas === 1 && lento.status === 'publicado' && (r1?.status === 'ja_rodando' || r2?.status === 'ja_rodando'), 'rodadas sobrepostas do agendador não publicam em dobro');
} catch (e) {
  console.error('ERRO NO TESTE:', e);
  fails++;
}
fs.rmSync(DIR, { recursive: true, force: true });
console.log(fails ? `\n${fails} falha(s)` : '\nTodos os testes passaram');
process.exit(fails ? 1 : 0);
