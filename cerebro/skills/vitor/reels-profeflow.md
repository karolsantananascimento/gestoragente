---
tipo: skill
agente: vitor
nome: reels-profeflow
descricao: Use em TODO vídeo (Reels, TikTok, Shorts) do cliente ProfeFlow: estilo aprovado em dois atos, problema no creme e solução no petróleo.
tags: [video, reels, profeflow, modelo]
---
# Reels do ProfeFlow (estilo aprovado)

Modelo tirado do vídeo aprovado `profeflow-reel-o-que-faz.mp4` (03/12/2026). Todo vídeo novo do ProfeFlow segue esta estrutura e este visual; muda só o roteiro.

## Em uma linha
Animação plana 9:16, ~38 s: **ato 1** no creme com grade mostra a bagunça (caderno, WhatsApp, planilha, aluno sumido); **cortina petróleo** com "O ProfeFlow junta tudo"; **ato 2** mostra um recurso por cena no celular; **ato 3** fecha com a oferta e a palavra-chave para o direct.

## Regras que não mudam
- Título da cena em Inter 900, CAIXA ALTA, com ponto final e sublinhado laranja #FEB452.
- Legenda palavra por palavra: a palavra falada fica laranja. No creme vai numa pílula petróleo #214750; no escuro, texto branco solto.
- Post-its laranja girados e ilustração plana com sombra suave. Sem foto, sem pessoas, sem dado de aluno real.
- Nada parado mais de 1,5 s. Uma ideia por cena, 2 a 5 s cada.
- Fechamento: botão laranja "Manda <PALAVRA> no direct" e seta turquesa desenhada. Sem preço.
- Siga o kit de marca do ProfeFlow ([[kit-de-marca]]): sem travessão, sem número inventado, sem jargão de software.

## Como montar o plano de edição
1. Leia o JSON abaixo e copie a estrutura (atos, tempos, componentes).
2. Troque só as dores do ato 1, os recursos do ato 2 (apenas os que existem) e a oferta do ato 3.
3. Escreva a locução primeiro; os tempos das cenas seguem a fala.
4. Salve o plano com `vitor_salvar_plano` citando "modelo: profeflow-reel-problema-solucao".

Base geral: [[plano-de-edicao]] · [[roteiro-de-reels]]

## JSON do modelo
```json
{
  "modelo": "profeflow-reel-problema-solucao",
  "descricao": "Reels animado do ProfeFlow em dois atos: a bagunça da escolinha (fundo creme) e a rotina resolvida no ProfeFlow (fundo petróleo), fechando com chamada para o direct. Ilustração plana, sem foto e sem pessoas.",
  "origem": "profeflow-reel-o-que-faz.mp4 (aprovado, 03/12/2026)",
  "formato": { "largura": 1080, "altura": 1920, "proporcao": "9:16", "fps": 30, "duracao_s": 38, "faixa_ideal_s": [30, 45], "video": "H.264 High, yuv420p", "audio": "AAC estéreo 48 kHz" },
  "paleta": {
    "creme_fundo": "#FBF6F3",
    "linha_grade_creme": "#DEDED9",
    "texto_escuro": "#23353A",
    "petroleo_faixa": "#214750",
    "petroleo_escuro_fundo": "#0F3740",
    "petroleo_tela": "#184B59",
    "laranja_destaque": "#FEB452",
    "turquesa": "#36B8B0",
    "coral_alerta": "#E0606A",
    "branco": "#FFFFFF",
    "papel_caderno": "#E9DDC7"
  },
  "tipografia": {
    "familia": "Inter",
    "titulo_cena": { "peso": 900, "caixa": "ALTA", "tamanho_px": 110, "entreletras": "-2%", "linhas_max": 2, "ponto_final": true, "cor_ato1": "texto_escuro", "cor_ato2": "branco" },
    "legenda": { "peso": 700, "tamanho_px": 52, "palavras_por_bloco": [2, 5], "cor": "branco", "palavra_falada": "laranja_destaque" },
    "numero_destaque": { "peso": 900, "tamanho_px": 220, "cor": "laranja_destaque" }
  },
  "grade_fundo": { "celula_px": 120, "ato1": "linhas #DEDED9 sobre creme", "ato2": "linhas petróleo um tom acima do fundo, bem sutis" },
  "componentes": {
    "titulo_cena": "Topo (y 330 a 540), centralizado, em caixa alta e com ponto final. Fica parado enquanto a legenda muda.",
    "sublinhado": "Barra laranja 120 x 12 px, cantos arredondados, centralizada logo abaixo do título.",
    "logo_pequeno": "Ato 2: logo profeflow pequeno (cerca de 130 px de largura) acima do título.",
    "legenda_karaoke": "Faixa em y 1300 a 1390, centralizada. Ato 1: pílula petróleo #214750 com raio 18 px e texto branco. Ato 2: sem pílula, texto branco direto no fundo. A palavra falada no momento fica laranja; troca a cada 0,3 a 0,5 s junto com a locução.",
    "postit": "Quadrado laranja #FEB452 com rótulo em caixa alta escuro (ALUNO, COBRADOR, SECRETÁRIO), girado entre -6° e +6°, com sombra suave.",
    "objetos": "Ilustração plana com sombra suave: caderno bege pautado, folha de planilha quadriculada, calculadora grafite, celular petróleo com balões ou lista, medalha, certificado, faixa de graduação.",
    "celular": "Corpo petróleo #184B59 com cantos arredondados; dentro, lista com bolinhas que ficam turquesa (presença), notificação branca, QR de Pix e carimbo PAGO laranja.",
    "alerta": "Círculo coral desenhado à mão em volta do post-it ALUNO, triângulo de atenção e a legenda pequena coral \"14 dias sem vir\".",
    "botao_cta": "Pílula laranja #FEB452, texto escuro em peso 700, sombra; abaixo, texto pequeno branco de apoio.",
    "seta": "Traço turquesa curvo desenhado em animação, saindo do botão e descendo para a borda (aponta para o direct/legenda)."
  },
  "movimento": {
    "entrada_objetos": "Pop com escala 0,85 → 1, leve rotação e desaceleração (ease-out), 250 a 350 ms; um objeto ou rótulo novo por frase da locução.",
    "trocas_de_cena": "Corte seco no ato 1; um único momento de virada: cortina (wipe) do petróleo escuro cobrindo o creme quando entra \"O ProfeFlow junta tudo\".",
    "desenho_a_mao": "Rabisco vermelho na planilha, círculo coral do alerta e seta turquesa aparecem sendo desenhados (traço progressivo, ~400 ms).",
    "sumir": "Aluno sumido: o post-it desliza e some com fade, deixando a cena vazia por um instante.",
    "ritmo": "Uma cena a cada 2 a 5 s; nada fica parado mais de 1,5 s sem alguma mudança (legenda, objeto ou estado do celular)."
  },
  "audio": {
    "locucao": "Locução em português do Brasil, conversada e próxima, frases curtas, falando com \"você\". A legenda segue palavra por palavra.",
    "trilha": "Trilha leve e animada por baixo da locução, sem disputar com a voz.",
    "final": "Últimos ~2 s em silêncio sobre a tela de chamada (respiro antes do loop)."
  },
  "estrutura": [
    { "ato": 1, "nome": "Problema", "fundo": "creme com grade", "cenas": [
      { "inicio": 0.0, "fim": 5.5, "titulo": "ERA PRA SER SÓ ESPORTE.", "visual": "caderno, planilha, calculadora e apito sobre a mesa; post-its ALUNO, COBRADOR e SECRETÁRIO entram um por frase", "locucao": "Você abriu uma escolinha pra ensinar esporte e virou cobrador, secretário e arquivista." },
      { "inicio": 5.5, "fim": 7.0, "titulo": "CADERNO", "visual": "caderno aberto; checks turquesa e X vermelhos aparecendo", "locucao": "Chamada no caderno," },
      { "inicio": 7.0, "fim": 8.5, "titulo": "WHATSAPP", "visual": "celular com balões: Já pagou? · Qual o Pix? · ?? · Pago amanhã · Esqueci · E o recibo?", "locucao": "mensalidade cobrada no WhatsApp," },
      { "inicio": 8.5, "fim": 10.5, "titulo": "PLANILHA", "visual": "planilha quadriculada riscada por um rabisco vermelho", "locucao": "planilha que ninguém atualiza" },
      { "inicio": 10.5, "fim": 12.7, "titulo": "ALUNO SUMIDO", "visual": "post-it ALUNO escorrega e some", "locucao": "e aluno sumindo sem ninguém perceber." }
    ]},
    { "ato": 2, "nome": "Solução", "fundo": "petróleo escuro com grade", "cenas": [
      { "inicio": 12.7, "fim": 15.5, "titulo": "", "visual": "cortina petróleo; logo profeflow grande no centro, depois celular com lista", "locucao": "O ProfeFlow junta tudo isso num lugar só." },
      { "inicio": 15.5, "fim": 17.5, "titulo": "CHAMADA EM SEGUNDOS.", "visual": "celular com lista; bolinhas ficam turquesa uma a uma", "locucao": "A chamada vira um toque no celular." },
      { "inicio": 17.5, "fim": 22.0, "titulo": "LEMBRETE + PIX.", "visual": "notificação \"Mensalidade vence em 3 dias\" → QR \"Pagar com Pix\" → carimbo PAGO", "locucao": "O responsável recebe o lembrete da mensalidade antes de vencer e paga no Pix." },
      { "inicio": 22.0, "fim": 25.5, "titulo": "ALERTA DE ALUNO EM RISCO.", "visual": "post-it ALUNO circulado em coral, \"14 dias sem vir\", triângulo de atenção", "locucao": "O sistema avisa quando um aluno começa a faltar, antes de ele desistir." },
      { "inicio": 25.5, "fim": 30.0, "titulo": "EVOLUÇÃO DE CADA ALUNO.", "visual": "faixa de graduação (azul → marrom com ponta preta), medalha e certificado; etiquetas Nível 3 e Sub-11", "locucao": "E a evolução de cada um fica registrada: faixa, nível, categoria." }
    ]},
    { "ato": 3, "nome": "Chamada", "fundo": "petróleo escuro com grade", "cenas": [
      { "inicio": 30.0, "fim": 38.0, "titulo": "", "visual": "logo grande no topo; 10 em laranja gigante; VAGAS e ESCOLA FUNDADORA em branco; botão laranja \"Manda FUNDADORA no direct\"; texto de apoio; seta turquesa desenhada", "locucao": "Estamos abrindo 10 vagas de Escola Fundadora. Manda FUNDADORA no direct que a gente entra em contato." }
    ]}
  ],
  "como_replicar": {
    "manter": ["os dois fundos e a virada por cortina", "título em caixa alta com sublinhado laranja", "legenda palavra por palavra com destaque laranja", "post-its laranja e ilustração plana", "um recurso por cena, mostrado no celular", "fechamento com botão laranja e palavra-chave para o direct"],
    "trocar_por_video": ["o problema do ato 1 (até 5 cenas de dor da rotina)", "os recursos do ato 2 (3 a 4, só os que existem no ProfeFlow)", "a palavra-chave e a oferta do ato 3 (sem preço)"],
    "proibido": ["travessão", "número inventado de resultado", "foto de banco ou pessoa real", "dado de aluno real", "jargão de software", "logo sobre fundo claro na versão branca"]
  }
}
```
