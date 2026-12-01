# MidIAut · Brand Guidelines (v1 · 01/12/2026)

> Legenda de origem: **[original]** arquivo ou definição oficial da marca · **[extraído]** lido do site midiaut.space em 01/12/2026 · **[proposto]** extensão criada para este kit, sem alterar o logo · **[validar]** depende de confirmação da marca.

## 1. Marca
- **O que é:** SaaS de gestão e automação de tráfego pago com IA. Transforma briefings em linguagem natural em rascunhos de campanha para Google Ads e Meta Ads. **[extraído]**
- **Princípio:** a IA automatiza etapas operacionais; as campanhas são criadas pausadas e a ativação é sempre de quem anuncia. **[extraído]**
- **Assinatura:** Inteligência para criar. Controle para anunciar. **[proposto]**
- **Atributos:** inteligência, performance, automação, agilidade, precisão, tecnologia, autonomia, segurança, simplicidade operacional.
- **Públicos:** gestores de tráfego, agências, departamentos de marketing, PMEs e negócios locais, e-commerces, empreendedores e autônomos.

## 2. Logotipo
- **Original:** raster 1254×1254, símbolo diagonal (três barras inclinadas: cinza, branca e verde com círculo) sobre o wordmark "MidIAut". **[original]** Não há arquivo vetorial. **[validar]**
- **Arquivos (pasta `logos/`):**
  | Arquivo | Origem |
  |---|---|
  | midiaut-logo-principal-fundo-preto.png | [original] |
  | midiaut-logo-principal-transparente.png | recorte do original |
  | midiaut-simbolo-transparente.png / -fundo-preto.png | recorte do original |
  | midiaut-logo-horizontal-DERIVADA.png | [proposto] recomposição, validar |
  | midiaut-logo-monocromatica-branca/preta-DERIVADA.png | [proposto] validar |
  | midiaut-favicon-64.png, midiaut-icone-app-1024.png, midiaut-avatar-1080.png | a partir do símbolo |
- **Área de proteção:** altura do círculo verde em todos os lados. **Tamanho mínimo:** 120 px (completo), 32 px (símbolo).
- **Proibido:** redesenhar, vetorizar aproximado e apresentar como original, recriar o wordmark com fonte parecida, distorcer, girar, recolorir, aplicar sombra/brilho/gradiente, usar versão colorida sobre fundo claro, colocar sobre fundos poluídos.

## 3. Cores
### Marca **[original]** (folha de cores)
| Nome | HEX | RGB | CMYK (aprox.) | Uso |
|---|---|---|---|---|
| Verde neon | #B4FF00 | 180, 255, 0 | 29, 0, 100, 0 | ponto focal, CTA, destaque "IA" (≤ ~10% da área) |
| Preto profundo | #050505 | 5, 5, 5 | 0, 0, 0, 98 | fundo principal (70–80%) |
| Branco | #F5F5F5 | 245, 245, 245 | 0, 0, 0, 4 | títulos e textos |
| Cinza metálico | #96989A | 150, 152, 154 | 3, 1, 0, 40 | elementos secundários |

### Interface **[extraído]** (CSS de midiaut.space)
Lima #B6FF45 · Lima claro #C8FF6B · Grafite #17191D · Grafite 2 #1E2127 · Grafite 3 #262A31 · Linha #2E333B · Cinza #777E8B · Texto 2 #A8AEBA. Atenção **[proposto]** #FFC24B · Erro #FF6B6B.

### Contraste (WCAG 2.2)
| Par | Razão | Resultado |
|---|---|---|
| #B4FF00 / #050505 | 16,7 | AAA |
| #F5F5F5 / #050505 | 18,7 | AAA |
| #96989A / #050505 | 7,0 | AAA |
| #B6FF45 / #17191D | 14,6 | AAA |
| #A8AEBA / #17191D | 7,9 | AAA |
| #4B7A00 / #F3F4F6 | 4,7 | AA (verde para fundo claro) |
| #B4FF00 / #F5F5F5 | 1,1 | reprovado: nunca |
| #B4FF00 / #96989A | 2,4 | reprovado: nunca |

**[validar]** Coexistem #B4FF00 (logo/comunicação) e #B6FF45 (interface), e os pretos #050505 (folha), #000000 (fundo do logo) e #17191D (site). Até a decisão: comunicação usa #B4FF00/#050505; telas do produto usam os tokens da interface.

## 4. Tipografia
- **Manrope** (Google Fonts, variável 200–800) **[extraído]**. Títulos 800, subtítulos 600–700, texto 400–500, rótulos 700 em caixa alta com espaçamento 0,1em.
- **Escala em 1080 px:** título 88–120 px · subtítulo 40–56 px · texto 28–32 px · mínimo 24 px. **[proposto]**
- **Wordmark:** fonte não identificada **[validar]**. Nunca reproduza o logo digitando o nome.

## 5. Direção de arte
Dark mode premium, minimalismo tecnológico, alto contraste, espaço negativo generoso, hierarquia forte, geometria derivada da diagonal do símbolo **[proposto]**, interface real e dados como imagem principal. Imagens de IA só para fundos, texturas metálicas, grids e objetos 3D minimalistas, sem texto e sem logo.

**Evitar:** robôs humanoides, cérebros digitais, partículas e neon em excesso, estética gamer, gradientes roxo/azul, layouts poluídos, fotos corporativas genéricas, números/depoimentos inventados.

## 6. Design system
Tokens em `design-tokens.css` / `design-tokens.json` (prefixo `--midiaut-`). Raios: 10 px (campos), 16 px (cards), pílula (botões). Foco: `0 0 0 4px rgba(182,255,69,.18)`. Botão primário lima com texto grafite; secundário contorno. Componentes de referência no `brand-manual.html`.

## 7. Templates
- **Formatos:** feed 1080×1350 · quadrado 1080×1080 · stories/reels 1080×1920 (250 px topo e 340 px base livres) · LinkedIn 1200×627 · capa LinkedIn 1128×191 · YouTube 1280×720 · avatar 1080×1080. Margem 72 px em 1080.
- **Estrutura:** rótulo (cinza, caixa alta) → título branco com uma palavra-chave em verde → subtítulo de uma frase → imagem de interface/KPI ("dados de exemplo") → CTA pílula verde + símbolo.
- **Mídia paga, 5 linhas:** 01 Automação · 02 Produtividade · 03 Agências · 04 Produto · 05 Conversão (exemplos no manual HTML).

## 8. Voz
Ver `tone-of-voice.md`. Resumo: profissional, direta, didática, confiante. "A IA prepara. Você decide." Nunca prometer resultado nem dizer que a IA ativa campanhas sozinha.

## 9. Arquivos do kit
| Arquivo | Status |
|---|---|
| brand-kit.json | produzido |
| design-tokens.json / design-tokens.css | produzido |
| brand-guidelines.md | produzido |
| brand-manual.html | produzido (abre offline; fonte via Google Fonts) |
| brand-manual.pdf | produzido a partir do HTML |
| tone-of-voice.md | produzido |
| designer-agent-prompt.md | produzido |
| logos/ | produzido (originais recortados + derivadas marcadas) |
| Logo vetorial (SVG/AI/PDF) | **depende da marca** |
| Fonte do wordmark | **depende da marca** |
| Capturas reais do sistema para templates e mockups | **depende de acesso/arquivos** |
| Handles oficiais das redes | **depende da marca** |
