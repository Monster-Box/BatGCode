import { emmetCSS, emmetHTML, emmetJSX } from 'emmet-monaco-es';
import { monaco } from './editor';

// emmet abbreviations like `!` -> html5 boilerplate, aligns editor with vscode
export function registerEmmet(): void {
  emmetHTML(monaco, ['html', 'vue', 'php', 'handlebars', 'razor']);
  emmetCSS(monaco, ['css', 'scss', 'less']);
  emmetJSX(monaco, ['javascript', 'typescript']);
}
