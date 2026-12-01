// Gera brand-kit.json e design-tokens.json/css da MidIAut (fonte: logo original, folha de cores e CSS de midiaut.space auditado em 01/12/2026).
const fs = require('node:fs'); const path = require('node:path');
const D = __dirname;
const hexRgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const cmyk = (h) => { const [r, g, b] = hexRgb(h).map((v) => v / 255); const k = 1 - Math.max(r, g, b); if (k === 1) return [0, 0, 0, 100]; return [r, g, b].map((v) => Math.round(((1 - v - k) / (1 - k)) * 100)).concat(Math.round(k * 100)); };
const lum = (h) => hexRgb(h).map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }).reduce((t, v, i) => t + v * [0.2126, 0.7152, 0.0722][i], 0);
const contraste = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return Math.round(((x + 0.05) / (y + 0.05)) * 10) / 10; };
const cor = (nome, hex, uso, origem) => ({ nome, hex, rgb: hexRgb(hex), cmyk_aprox: cmyk(hex), uso, origem });

const marca = [
  cor('Verde neon', '#B4FF00', 'Ponto focal: palavra-chave, CTA, dado principal, letras IA do logo. Máx. ~10% da área.', 'folha de cores oficial + logo (medido #B4FB0A)'),
  cor('Preto profundo', '#050505', 'Fundo principal das peças de comunicação.', 'folha de cores oficial (logo medido #000000)'),
  cor('Branco', '#F5F5F5', 'Títulos e textos sobre fundo escuro.', 'folha de cores oficial'),
  cor('Cinza metálico', '#96989A', 'Elementos secundários, barra cinza do símbolo, apoio.', 'folha de cores oficial'),
];
const interface_ = [
  cor('Lima', '#B6FF45', 'Acento da interface: botões primários, foco, gráficos.', 'CSS do site (--lima)'),
  cor('Lima claro', '#C8FF6B', 'Hover do acento, segundo tom de gráficos.', 'CSS do site (--lima-2)'),
  cor('Grafite', '#17191D', 'Fundo da interface e theme-color.', 'CSS do site (--grafite)'),
  cor('Grafite 2', '#1E2127', 'Superfícies e cards.', 'CSS do site (--grafite-2)'),
  cor('Grafite 3', '#262A31', 'Superfícies elevadas e hover.', 'CSS do site (--grafite-3)'),
  cor('Linha', '#2E333B', 'Bordas e divisórias.', 'CSS do site (--linha)'),
  cor('Cinza', '#777E8B', 'Texto terciário, ícones inativos.', 'CSS do site (--cinza)'),
  cor('Texto secundário', '#A8AEBA', 'Texto de apoio em fundo escuro.', 'CSS do site (--texto-2)'),
  cor('Branco puro', '#FFFFFF', 'Texto principal da interface.', 'CSS do site (--branco)'),
];
const claro = [
  cor('Fundo claro', '#F3F4F6', 'Tema claro: fundo.', 'CSS do site (--claro-2)'),
  cor('Linha clara', '#E2E5EA', 'Tema claro: bordas.', 'CSS do site (--claro-linha)'),
  cor('Texto claro 2', '#4B515C', 'Tema claro: texto de apoio.', 'CSS do site (--texto-claro-2)'),
  cor('Verde para fundo claro', '#4B7A00', 'Destaque verde legível sobre fundo claro.', 'CSS do site'),
];
const funcionais = [
  cor('Sucesso', '#B6FF45', 'Confirmação, campanha ativa.', 'CSS do site'),
  cor('Erro', '#FF6B6B', 'Erro e falha.', 'CSS do site'),
  cor('Erro claro', '#FF8A8A', 'Texto de erro sobre fundo escuro.', 'CSS do site'),
  cor('Atenção (proposta)', '#FFC24B', 'Pendências antes de criar. EXTENSÃO PROPOSTA, não está no site.', 'proposta'),
];
const pares = [['#B4FF00', '#050505'], ['#F5F5F5', '#050505'], ['#96989A', '#050505'], ['#B6FF45', '#17191D'], ['#A8AEBA', '#17191D'], ['#4B7A00', '#F3F4F6'], ['#B4FF00', '#F5F5F5'], ['#B4FF00', '#96989A']].map(([a, b]) => ({ frente: a, fundo: b, contraste: contraste(a, b), wcag: contraste(a, b) >= 7 ? 'AAA' : contraste(a, b) >= 4.5 ? 'AA' : contraste(a, b) >= 3 ? 'AA só para texto grande' : 'reprovado' }));

const kit = {
  brand_name: 'MidIAut',
  brand_description: 'SaaS de gestão e automação de tráfego pago com inteligência artificial: transforma briefings em linguagem natural em campanhas para Google Ads (Pesquisa) e Meta Ads (Facebook e Instagram). A IA prepara; a pessoa revisa, cria pausada e decide quando ativar.',
  website: 'https://midiaut.space',
  positioning: 'Do briefing à campanha em minutos, sem tirar o controle de quem anuncia. Menos operação, mais estratégia.',
  tagline: 'Inteligência para criar. Controle para anunciar.',
  target_audience: ['Gestores de tráfego pago', 'Agências de marketing', 'Departamentos de marketing', 'Pequenas e médias empresas e negócios locais', 'E-commerces', 'Empreendedores', 'Profissionais autônomos e prestadores de serviço'],
  brand_personality: ['Inteligência', 'Performance', 'Automação', 'Agilidade', 'Precisão', 'Tecnologia', 'Autonomia', 'Segurança', 'Simplicidade operacional', 'Maturidade tecnológica sem parecer IA genérica'],
  tone_of_voice: { atributos: ['Profissional', 'Direto', 'Inteligente', 'Didático', 'Confiante', 'Objetivo', 'Comercial sem exageros', 'Técnico sem ser inacessível'], principio: 'A IA automatiza etapas operacionais; o usuário mantém o controle das campanhas.', nunca: ['Resultado garantido', 'Lucro automático', 'Ativação autônoma de campanhas', 'Slogan antigo "Tráfego em piloto automático"'] },
  logo_assets: {
    status: 'Só existe arquivo raster (1254×1254 px). Versões marcadas DERIVADA foram geradas a partir dele e precisam do vetor oficial para validação.',
    descricao: 'Símbolo de três barras diagonais arredondadas (cinza metálico, branco e verde neon, com degradê metálico nas duas primeiras) em composição ascendente, com círculo verde acima da terceira barra; wordmark MidIAut com IA em verde neon e demais letras em branco sobre preto.',
    arquivos: { principal_fundo_preto: 'logos/midiaut-logo-principal-fundo-preto.png', principal_transparente: 'logos/midiaut-logo-principal-transparente.png', simbolo: 'logos/midiaut-simbolo-transparente.png', simbolo_fundo_preto: 'logos/midiaut-simbolo-fundo-preto.png', horizontal: 'logos/midiaut-logo-horizontal-DERIVADA.png', monocromatica_branca: 'logos/midiaut-logo-monocromatica-branca-DERIVADA.png', monocromatica_preta_e_fundo_claro: 'logos/midiaut-logo-monocromatica-preta-DERIVADA.png', favicon: 'logos/midiaut-favicon-64.png', icone_app: 'logos/midiaut-icone-app-1024.png', avatar: 'logos/midiaut-avatar-1080.png', url_publica: 'https://gestoragente.onrender.com/brand/midiaut/logo.png' },
    area_de_protecao: 'Altura do círculo verde do símbolo em todos os lados.',
    tamanho_minimo: { completo_px: 120, simbolo_px: 32 },
    usos_incorretos: ['Alterar cores ou inverter o verde', 'Distorcer, inclinar ou girar', 'Mudar espaçamento ou proporção entre símbolo e wordmark', 'Aplicar sombra, contorno, brilho ou 3D', 'Recriar o wordmark com outra fonte', 'Colocar sobre fundo sem contraste ou foto poluída', 'Usar o verde do IA em outras letras'],
  },
  color_palette: { marca, interface: interface_, tema_claro: claro, funcionais, proporcoes: { fundo_escuro: '70–80%', branco_e_cinzas: '15–20%', verde: 'até 10%' }, combinacoes_permitidas: ['Verde sobre preto/grafite', 'Branco sobre preto/grafite', 'Cinza metálico sobre preto', '#4B7A00 sobre fundo claro'], combinacoes_proibidas: ['Verde sobre branco (texto)', 'Verde sobre cinza metálico', 'Roxo ou azul como cor de marca', 'Mais de um acento além do verde'], contraste_wcag: pares, pendente: 'Validar qual verde é oficial para comunicação (#B4FF00 do logo × #B6FF45 da interface) e qual preto (#050505 × #000000 × #17191D).' },
  typography: { oficial: 'Manrope (variável 200–800), usada no site (/fonts/Manrope.woff2) e disponível no Google Fonts', wordmark: 'Fonte do wordmark não identificada com segurança; não recriar o logo com fonte parecida.', pesos: { 800: 'títulos, números, botões', 700: 'subtítulos e rótulos', 600: 'destaques', 500: 'interface', 400: 'texto corrido' }, escala_web: { h1: '800 48–64px/1.05 -0.02em', h2: '800 36–44px/1.1', h3: '700 24–28px/1.2', h4: '700 20px/1.3', h5: '700 16px/1.4', h6: '700 13px/1.4 caixa alta +0.08em', corpo: '400 16px/1.6', legenda: '500 13px/1.5', botao: '800 15px/1.2', numero_kpi: '800 tabular' }, escala_social_1080: { titulo: '800 88–120px -0.02em', subtitulo: '600 32–40px', texto: '400 28–32px/1.4', rotulo: '700 22–24px caixa alta +0.08em' } },
  spacing: { base_px: 4, escala: [4, 8, 12, 16, 24, 32, 48, 64, 96], margem_social_1080_px: 72 },
  border_radius: { sm: '10px', md: '12px', lg: '16px (--raio do site)', xl: '20px', pill: '99px', circulo: '50%' },
  shadows: { elevada: '0 30px 80px rgba(0,0,0,.4)', modal: '0 30px 80px rgba(0,0,0,.45), 0 0 0 1px rgba(255,255,255,.03)', brilho_verde: '0 0 60px rgba(182,255,69,.1)', foco: '0 0 0 4px rgba(182,255,69,.18)' },
  gradients: { realce_card: 'linear-gradient(180deg, rgba(182,255,69,.07), #1E2127 40%)', marca_texto: 'linear-gradient(transparent 60%, #B6FF45 60%)', metalico_simbolo: 'branco → cinza metálico (barras do símbolo)', proibidos: ['roxo', 'azul', 'arco-íris'] },
  iconography: { estilo: 'Linha 1,75–2 px, cantos arredondados, geométricos, sem preenchimento (ex.: Lucide)', cor: 'branco ou cinza; verde só no ícone ativo/destaque', status: 'EXTENSÃO PROPOSTA' },
  graphic_elements: { originais: ['Inclinação diagonal do símbolo', 'Barras arredondadas', 'Círculo verde'], extensoes_propostas: ['Barras diagonais como moldura ou ritmo de layout', 'Gráficos de crescimento e linhas de tendência', 'Cards de KPI flutuantes', 'Mockups da interface real', 'Grid tecnológico sutil (1px #2E333B)', 'Textura metálica discreta', '3D minimalista (formas arredondadas)'] },
  photography_style: 'Pessoas reais trabalhando em notebook ou celular, ambientes contemporâneos, luz natural, fundo escurecido, tratamento neutro; telas sempre com a interface real ou mockup fiel e aviso "dados de exemplo".',
  illustration_style: 'Evitar ilustração figurativa; usar elementos geométricos derivados do símbolo e representações de interface.',
  ui_components: { botao_primario: 'fundo #B6FF45, texto #17191D 800 15px, raio pill, hover #C8FF6B, foco anel rgba(182,255,69,.18) 4px, disabled 40% opacidade', botao_secundario: 'borda 1px #2E333B, texto #FFFFFF, hover fundo #262A31', campo: 'fundo #1E2127, borda #2E333B, raio 12px, foco borda #B6FF45 + anel', card: 'fundo #1E2127 com realce_card, borda #2E333B, raio 16px, sombra elevada', badge: 'pill 12px 700; ativo verde, pausado cinza, erro #FF6B6B', tabela: 'cabeçalho #A8AEBA 700 12px caixa alta, linhas #2E333B', grafico: ['#B6FF45', '#C8FF6B', '#96989A', '#F5F5F5', '#4B7A00'], briefing_ia: 'campo de texto grande com rótulo "Descreva o que deseja anunciar", resultado em card com pendências destacadas', status: 'Extraído do site + extensões propostas; não altera funcionalidades do sistema.' },
  social_media_templates: { formatos: { feed: '1080×1350', quadrado: '1080×1080', stories_reels: '1080×1920 (topo 250px e base 340px livres)', linkedin: '1200×627', capa_linkedin: '1128×191', youtube_thumb: '1280×720', avatar: '1080×1080' }, tipos: ['Institucional', 'Funcionalidade', 'Conversão', 'Educacional', 'Case (somente real e autorizado)', 'Comparação (somente dados reais)', 'Indicadores (dados reais ou de exemplo rotulados)', 'Novidade', 'Depoimento (somente real e autorizado)', 'Carrossel educativo', 'Capa de Reels', 'Stories', 'Anúncio', 'Planos (preço conferido no site)', 'Teste grátis'], regra_base: 'Margem 72px; título Manrope 800 branco com uma palavra em verde; interface ou dado como imagem principal; logo símbolo no canto inferior ou completo no topo.' },
  advertising_templates: { linhas: [{ id: '01', tema: 'Automação', headline: 'Crie campanhas de tráfego pago com IA.' }, { id: '02', tema: 'Produtividade', headline: 'Menos operação. Mais estratégia.' }, { id: '03', tema: 'Agências', headline: 'Escale sua operação de mídia paga.' }, { id: '04', tema: 'Produto', headline: 'Do briefing à campanha em minutos.' }, { id: '05', tema: 'Conversão', headline: 'Sua próxima campanha começa com uma ideia.' }], formatos: ['Meta 1080×1350 e 1080×1920', 'Google Display conforme tamanhos IAB'], regra: 'Capturas reais ou mockups fiéis; nada de resultados inventados.' },
  layout_rules: ['Uma ideia por peça', 'Espaço negativo generoso', 'Alinhamento à esquerda com margem 72px', 'Elementos diagonais na inclinação do símbolo', 'Verde só no ponto focal', 'Logo com área de proteção'],
  accessibility_rules: ['Contraste AA mínimo (4.5:1 texto, 3:1 texto grande)', 'Nunca verde sobre branco', 'Texto mínimo 24px em peças 1080', 'Legendas em vídeos', 'Texto alternativo nas imagens'],
  prohibited_elements: ['Robôs humanoides', 'Cérebros digitais', 'Excesso de partículas e neon', 'Estética gamer', 'Gradientes roxos/azuis', 'Layouts poluídos', 'Ilustrações infantis', 'Fotos corporativas genéricas', 'Templates amadores', 'Resultados, depoimentos ou percentuais inventados', 'Promessa de ativação automática'],
  approved_copy: { expressoes: ['Inteligência para criar. Controle para anunciar.', 'Menos operação. Mais estratégia.', 'Tráfego pago com inteligência artificial.', 'Automatize sua operação.', 'Transforme briefings em campanhas.', 'A IA prepara. Você decide.'], ctas: ['Teste grátis por 7 dias', 'Começar grátis', 'Criar minha primeira campanha com IA', 'Conhecer funcionalidades', 'Ver como funciona'], fatos_do_site: ['Campanhas criadas pausadas; a ativação exige confirmação', 'Limites de orçamento diário por campanha', 'Campanhas nas próprias contas de anúncios do cliente', 'Credenciais de API criptografadas', 'Teste de 7 dias sem cartão; plano Grátis com 1 campanha por mês', 'Planos Agência e Escala atendem de 3 a 5 clientes com chaves e campanhas separadas'] },
  image_generation_rules: ['Gerar só fundos, texturas metálicas, grids e objetos 3D minimalistas', 'Sem texto e sem logo na imagem gerada', 'Paleta preto/grafite com acento verde', 'Aplicar texto, interface e logo original por composição'],
  content_generation_rules: ['Consultar este kit antes de qualquer peça', 'Usar só funcionalidades e preços confirmados no site (conferir antes de publicar)', 'Rotular números de exemplo', 'Deixar claro que a IA prepara e a pessoa decide'],
  quality_assurance_rules: ['Logo original e sem distorção', 'Cores exatas do kit', 'Manrope nos pesos corretos', 'Contraste AA', 'Nada fora das margens', 'Hierarquia clara em 2 segundos', 'Nenhuma informação comercial inventada', 'Diferenciar elementos originais, extraídos do sistema e extensões propostas'],
  origem_dos_elementos: { originais: ['Logo raster', 'Folha de cores (4 cores)'], extraidos_do_site: ['Paleta da interface', 'Manrope', 'Raios, sombras e gradientes', 'Textos de produto e planos'], extensoes_propostas: ['Cor de atenção', 'Iconografia', 'Elementos gráficos complementares', 'Versões derivadas do logo', 'Escalas tipográficas'] },
  atualizado_em: '2026-12-01',
};
fs.writeFileSync(path.join(D, 'brand-kit.json'), JSON.stringify(kit, null, 2));

const tokens = { color: { brand: { neon: '#B4FF00', black: '#050505', white: '#F5F5F5', metal: '#96989A' }, ui: { lime: '#B6FF45', lime2: '#C8FF6B', graphite: '#17191D', graphite2: '#1E2127', graphite3: '#262A31', line: '#2E333B', gray: '#777E8B', text2: '#A8AEBA', white: '#FFFFFF' }, light: { bg: '#F3F4F6', line: '#E2E5EA', text2: '#4B515C', green: '#4B7A00' }, state: { success: '#B6FF45', error: '#FF6B6B', errorLight: '#FF8A8A', warning: '#FFC24B' } }, font: { family: "'Manrope', system-ui, -apple-system, 'Segoe UI', sans-serif", weight: { regular: 400, medium: 500, semibold: 600, bold: 700, extrabold: 800 } }, space: { 1: '4px', 2: '8px', 3: '12px', 4: '16px', 5: '24px', 6: '32px', 7: '48px', 8: '64px', 9: '96px' }, radius: { sm: '10px', md: '12px', lg: '16px', xl: '20px', pill: '99px' }, shadow: { raised: '0 30px 80px rgba(0,0,0,.4)', glow: '0 0 60px rgba(182,255,69,.1)', focus: '0 0 0 4px rgba(182,255,69,.18)' }, breakpoint: { sm: '480px', md: '768px', lg: '1024px', xl: '1280px' } };
fs.writeFileSync(path.join(D, 'design-tokens.json'), JSON.stringify(tokens, null, 2));
const flat = (o, p = '') => Object.entries(o).flatMap(([k, v]) => (typeof v === 'object' ? flat(v, p + k + '-') : [`  --midiaut-${p}${k}: ${v};`]));
fs.writeFileSync(path.join(D, 'design-tokens.css'), `/* MidIAut · design tokens (gerado de design-tokens.json) */\n@import url('https://fonts.googleapis.com/css2?family=Manrope:wght@400;500;600;700;800&display=swap');\n:root {\n${flat(tokens).join('\n')}\n}\n`);
JSON.parse(fs.readFileSync(path.join(D, 'brand-kit.json'), 'utf8')); JSON.parse(fs.readFileSync(path.join(D, 'design-tokens.json'), 'utf8'));
console.log('JSON válidos. Contrastes:', pares.map((p) => `${p.frente}/${p.fundo}=${p.contraste} ${p.wcag}`).join(' · '));
