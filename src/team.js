import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config, platformStatus } from './config.js';
import { store } from './store.js';
import { redesDe } from './platforms/social.js';

// Redes da Mariana: cada cliente conecta as próprias contas, então o status é "quantos clientes ativos têm a rede conectada".
export function redesPorCliente() {
  const ativos = store.clientes().filter((c) => !c.arquivado);
  const de = (rede) => ativos.filter((c) => { try { return !!redesDe(c.id)[rede]; } catch { return false; } }).map((c) => c.nome);
  const item = (nome, rede) => { const l = de(rede); return { nome, ok: l.length > 0, nota: l.length ? `${l.length} cliente${l.length > 1 ? 's' : ''}: ${l.join(', ')}` : 'nenhum cliente conectado' }; };
  return [item('Instagram', 'instagram'), item('Facebook', 'facebook'), item('LinkedIn', 'linkedin'), { nome: 'TikTok', ok: false, nota: 'em breve' }];
}

const here = path.dirname(fileURLToPath(import.meta.url));
export const promptOf = (id) => {
  try { return fs.readFileSync(path.join(here, '..', 'prompts', `${id}.md`), 'utf8'); } catch { return ''; }
};

// O time. Para mudar a função de alguém, edite aqui e o arquivo prompts/<id>.md.
export const AGENTS = [
  {
    id: 'camila', nome: 'Camila', cargo: 'Gestora de tráfego', emoji: '📈',
    expertise: 'Domina os formatos de anúncio: Instagram/Facebook, Reels, TikTok, YouTube (widescreen e Shorts) e Google Display (todos os tamanhos). Escolhe o formato certo para o objetivo da campanha.',
    funcao: 'Cria, analisa e otimiza campanhas de Google Ads e Meta Ads. Toda mudança passa por aprovação humana.',
    entrega: 'Propostas de campanhas e otimizações na fila de aprovações',
    ferramentas: 'google_*, meta_* (e linkedin_* em beta)',
    integracoes: () => { const p = platformStatus(); return [{ nome: 'Google Ads', ok: p.google }, { nome: 'Meta Ads', ok: p.meta }]; },
  },
  {
    id: 'hugo', nome: 'Hugo', cargo: 'Planejamento e redação sênior (IA)', emoji: '🗓️',
    expertise: 'Domina os formatos: Instagram/Facebook (feed 4:5, carrossel, story), Reels, TikTok, YouTube (widescreen 16:9 e Shorts) e Google Display (todos os tamanhos IAB e responsivos). Escreve o texto, o roteiro e o briefing já nas medidas e regras do formato marcado no pedido.',
    funcao: 'Monta a pauta de conteúdos já decidindo o formato: feed/carrossel/story/Display seguem para o designer (Luiz) com o briefing da arte; Reels/TikTok/Shorts/YouTube seguem para o editor de vídeo (Vítor) com o roteiro cena a cena.',
    entrega: 'Pautas em "Em arte" (Luiz) ou "Em vídeo" (Vítor), conforme o formato',
    ferramentas: 'hugo_criar_pauta (formato_midia + roteiro), conteudo_revisar, marca_ver, conteudo_listar',
    integracoes: () => [{ nome: 'Kit da marca', ok: true }],
  },
  {
    id: 'luiz', nome: 'Luiz', cargo: 'Diretor de arte sênior (IA)', emoji: '🎨',
    expertise: 'Domina os formatos: Instagram/Facebook (feed 4:5, carrossel, story), Reels, TikTok, YouTube (widescreen 16:9 e Shorts) e Google Display (todos os tamanhos IAB e responsivos). Cria a arte exatamente nas medidas pedidas, respeitando zonas seguras (story, Reels, TikTok, Shorts) e uma arte por tamanho no Display.',
    funcao: 'Recebe o briefing das peças de imagem (feed, carrossel, story, Display) e cria a arte dentro dos padrões da marca. Registra o link da arte pronta. Vídeo é com o Vítor.',
    entrega: 'Arte pronta, que sobe para aprovação humana',
    ferramentas: 'luiz_registrar_arte, marca_ver, conteudo_listar',
    integracoes: () => [{ nome: 'Canva (pelo conector do Claude)', ok: null }],
  },
  {
    id: 'vitor', nome: 'Vítor', cargo: 'Editor de vídeo (IA)', emoji: '🎬',
    expertise: 'Domina vídeo vertical e horizontal: Reels, TikTok, YouTube Shorts (9:16) e YouTube widescreen (16:9). Ritmo de corte, gancho nos 3 primeiros segundos, legendas na tela, zonas seguras de cada plataforma, trilha e capa.',
    funcao: 'Recebe as pautas de vídeo do Hugo e cria o vídeo a partir do roteiro: monta o plano de edição cena a cena (tempos, falas, texto na tela, prompts de geração, trilha, capa) e entrega o vídeo pronto para aprovação humana.',
    entrega: 'Plano de edição no card e vídeo pronto (link https), que sobe para aprovação humana',
    ferramentas: 'vitor_salvar_plano, vitor_renderizar_video, vitor_registrar_video, marca_ver, formatos_ver, conteudo_listar',
    integracoes: () => [{ nome: 'OpenHiggsfield / OpenScreen (fluxo manual)', ok: null }],
  },
  {
    id: 'mariana', nome: 'Mariana', cargo: 'Agendamento (IA)', emoji: '📣',
    expertise: 'Conhece os canais e formatos: agenda feed, carrossel, story e Reels; entrega as peças de TikTok, YouTube e Google Display prontas para publicar onde ainda não há integração direta.',
    funcao: 'Depois da aprovação humana, agenda cada post no canal certo, na data do cronograma.',
    entrega: 'Posts agendados/publicados em Instagram, Facebook, LinkedIn e TikTok',
    ferramentas: 'mariana_agendar, mariana_cronograma',
    integracoes: () => redesPorCliente(),
  },
  {
    id: 'felipe', nome: 'Felipe Macedo', cargo: 'Vendedor / SDR (IA)', emoji: '💼',
    funcao: 'Recebe leads das campanhas, conversa no WhatsApp, no Direct do Instagram, no Messenger e por e-mail, aborda quem comenta nos posts e anúncios e listas do CRM (com consentimento e aprovação) e pré-qualifica, passando os bons leads para a equipe.',
    entrega: 'Leads qualificados com resumo, score e conversa completa',
    ferramentas: 'felipe_listar_leads, felipe_ver_conversa',
    integracoes: () => { const p = platformStatus(); return [{ nome: 'WhatsApp Business', ok: !!p.whatsapp }, { nome: 'Instagram e Messenger', ok: !!(config.social.fbPageToken || config.meta.token) }, { nome: 'E-mail (Resend)', ok: !!(config.resendKey && (config.vendas.emailFrom || config.mailFrom)) }]; },
  },
];

export const teamInfo = () => AGENTS.map(({ integracoes, ...a }) => ({ ...a, integracoes: integracoes() }));
