---
tipo: skill
agente: todos
nome: nao-repetir-conteudo
descricao: Use ANTES de criar qualquer pauta, carrossel ou vídeo: como checar o que o cliente já publicou e garantir que a peça nova traz tema, gancho ou recurso inédito.
tags: [pauta, repeticao, calendario, qualidade]
---
# Não repetir conteúdo

Seguidor que vê a mesma ideia duas vezes para de prestar atenção. Toda peça nova precisa trazer **pelo menos uma coisa inédita** para quem já acompanha o perfil.

## Antes de criar
1. Rode `conteudo_listar` do cliente (todas as peças, inclusive aprovadas e publicadas) e as memórias do cliente (`cerebro_buscar`).
2. Anote, para cada peça existente: **tema** (a dor ou o assunto), **gancho** (a primeira frase ou a capa), **recurso mostrado** (o que do produto aparece) e **CTA**.
3. A peça nova só segue se mudar o tema, ou se, no mesmo tema, mudar o ângulo **e** o gancho **e** o recurso mostrado.

## O que conta como repetição
- Mesmo gancho ou capa com outras palavras ("Seu aluno sumiu?" e "Aluno sumindo sem você ver?").
- Mesma lista de dores na mesma ordem (caderno, WhatsApp, planilha) abrindo outro vídeo.
- Mesmo recurso como estrela da peça em menos de 4 semanas.
- Mesma CTA com a mesma oferta em duas peças seguidas. Alterne as palavras-chave do direct.

## Como variar sem perder a marca
- **Ângulo:** dor → bastidor → passo a passo → mito x verdade → antes e depois → pergunta para o público.
- **Personagem:** dono, professor, responsável (pai ou mãe), sócio.
- **Recurso:** gire os módulos que ainda não apareceram antes de repetir um que já foi estrela.
- **Formato:** o mesmo assunto pode voltar em outro formato só com ângulo novo (um carrossel didático não é a versão em lâminas do Reels).
- O **estilo visual** se repete de propósito (é a identidade); o que não se repete é a mensagem.

## O sistema ajuda
`hugo_criar_pauta` compara título e legenda com as peças do mesmo cliente. Se voltar `aviso_repeticao`, a pauta foi criada, mas reescreva com `hugo_atualizar_pauta` usando outro ângulo, ou explique no objetivo por que a repetição é intencional (ex.: série, campanha de lançamento).

Relacionadas: [[calendario-editorial]] · [[carrossel-educativo]] · [[roteiro-de-reels]] · [[reels-profeflow]]
