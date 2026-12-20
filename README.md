# folha

Editor de markdown simples para desktop (macOS, Windows, Linux), feito com Tauri 2.

Abre um `.md` e mostra o texto formatado. Sem barra de ferramentas, sem menus: só o documento.

## Atalhos

| Atalho (Ctrl no Windows/Linux) | O que faz |
| --- | --- |
| ⌘O | Abrir arquivo |
| ⌘E | Alternar entre leitura e edição |
| ⌘S | Salvar |
| ⌘B | Mostrar ou esconder os arquivos |
| ⌘⇧O | Abrir pasta na barra de arquivos |
| ⌘, | Configurações |

Também dá para arrastar um `.md` para a janela, ou abrir pelo terminal: `folha notas.md`.

## Rodar

```bash
pnpm install
pnpm tauri dev            # desenvolvimento
pnpm tauri dev -- -- exemplo.md   # já abrindo um arquivo
pnpm tauri build          # instalador para o sistema atual
```

Precisa de Rust e Node. No Linux, também das dependências do WebKitGTK ([lista](https://tauri.app/start/prerequisites/)).

## Como é feito

- `src-tauri/src/lib.rs`: quatro comandos, `read_file`, `write_file`, `list_dir` (árvore) e `initial_file` (arquivo passado na linha de comando).
- `src/main.ts`: a tela. `src/editor.ts`: editor (CodeMirror). `src/tree.ts`: árvore de arquivos. `src/settings.ts`: tema e modo de edição, guardados no localStorage.
- Na tela: Markdown com `marked`, HTML limpo com `DOMPurify` antes de entrar na página (um `.md` pode trazer `<script>`).
- `src/styles.css`: identidade "Serif & Mono" (a do Paradigma até 06/11/2026): preto e branco, Instrument Serif nos títulos, Geist Mono no resto, réguas de 1px, cantos retos, sombra pontilhada nas superfícies elevadas. Fontes embutidas pelo Fontsource.
