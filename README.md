# folha

Editor de notas para desktop (macOS, Windows, Linux), feito com Tauri 2. Abre uma pasta do Obsidian (cofre) e lê os mesmos tipos de arquivo que ele.

A interface segue o layout do Obsidian (faixa de ícones, explorador, abas, painel direito, busca rápida, configurações) com a identidade "Aqua de hoje": o material do Mac OS X de 2001 (botões em pílula com brilho, seleção em azul degradê, lista lateral azul-acinzentada, campos afundados, bolinhas de vidro no grafo) numa composição limpa, com Lucida Grande e grade de pontos atrás do grafo, do canvas e do PDF.

## O que abre

| Tipo | Extensões | Como aparece |
| --- | --- | --- |
| Notas | md | Leitura e edição. Na leitura: propriedades, `[[links]]`, `![[embeds]]`, callouts, tarefas e tabelas |
| Canvas | canvas | Quadro com cartões, grupos e setas. Arrastar move, ⌘ + roda dá zoom, duplo clique enquadra. ⌘E edita o JSON |
| Bases | base | Tabela, cartões ou lista, com filtros, fórmulas, ordem e agrupamento. ⌘E edita o YAML |
| Imagens | avif, bmp, gif, jpeg, jpg, png, svg, webp | Imagem na tela |
| Áudio | flac, m4a, mp3, ogg, wav, webm, 3gp | Player |
| Vídeo | mkv, mov, mp4, ogv, webm | Player |
| PDF | pdf | Páginas desenhadas pelo pdf.js, sob demanda |

Também tem o grafo das notas (⌘G), com as opções do Obsidian (filtros, tags, anexos, órfãos, setas, tamanho dos pontos, espessura das linhas e forças) e um grafo local no painel direito; a busca no texto de todas as notas (⌘⇧F); e a nota do dia (ícone de calendário).

## Atalhos

| Atalho (Ctrl no Windows/Linux) | O que faz |
| --- | --- |
| ⌘O | Busca rápida (abrir arquivo ou criar nota) |
| ⌘N | Nova nota |
| ⌘T, ⌘W | Nova aba, fechar aba |
| ⌘E | Alternar leitura e edição |
| ⌘S | Salvar agora (o app salva sozinho) |
| ⌘G | Grafo |
| ⌘⇧F | Buscar em todas as notas |
| ⌘⇧O | Abrir pasta como cofre |
| ⌘⌥← ⌘⌥→ | Voltar e avançar |
| ⌃Tab | Próxima aba |
| ⌘, | Configurações |

Dá para arrastar arquivos para a janela, ou abrir pelo terminal: `folha notas.md`. Abrir um arquivo de dentro de um cofre (pasta com `.obsidian`) abre o cofre inteiro.

## Rodar

```bash
pnpm install
pnpm tauri dev            # desenvolvimento
pnpm tauri dev -- -- exemplo.md   # já abrindo um arquivo
pnpm tauri build          # instalador para o sistema atual
```

Precisa de Rust e Node. No Linux, também das dependências do WebKitGTK ([lista](https://tauri.app/start/prerequisites/)).

## Como é feito

- `src-tauri/src/lib.rs`: comandos de arquivo (`read_file`, `write_file`, `create_file`, `create_dir`, `rename_path`, `exists`, `list_dir`), `scan_vault` (lê o cofre inteiro uma vez: caminhos, datas e o texto das notas), `vault_root` e `initial_file`. Imagens, áudio, vídeo e PDF chegam pelo protocolo de arquivos do Tauri.
- `src/vault.ts`: índice do cofre (propriedades, tags, links resolvidos como no Obsidian, links de entrada).
- `src/main.ts`: abas, histórico, salvamento automático, painéis e atalhos. `src/tree.ts`: explorador. `src/switcher.ts`: busca rápida. `src/search.ts`: busca no texto. `src/settings.ts`: configurações.
- `src/markdown.ts`: leitura com `marked`, HTML limpo com `DOMPurify` (um `.md` pode trazer `<script>`).
- `src/views/`: `canvas.ts`, `base.ts` e `baseExpr.ts` (as fórmulas das bases, interpretadas sem `eval`), `graph.ts` (d3-force), `media.ts`, `pdf.ts`.
- `src/styles.css`: tokens e materiais da identidade Aqua de hoje (claro e escuro); as variáveis com nome do Obsidian apontam para eles. Usa a Lucida Grande do macOS (Inter ou a fonte do sistema nos outros).

## Limites conhecidos

- Bases: sem a linha de resumos (`summaries`) e sem as visões de mapa.
- Canvas é só leitura; para mudar, ⌘E e editar o JSON.
- Renomear um arquivo não atualiza os links que apontam para ele.
- Os formatos de áudio e vídeo que tocam dependem do WebView de cada sistema (no Linux, dos codecs do GStreamer).
