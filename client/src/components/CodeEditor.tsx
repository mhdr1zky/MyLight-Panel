import { useEffect, useState } from 'react';
import CodeMirror from '@uiw/react-codemirror';
import { oneDark } from '@codemirror/theme-one-dark';
import type { Extension } from '@codemirror/state';
import type { CodeLangId } from './codeLang';

export { CODE_LANG_OPTIONS, detectCodeLanguage, type CodeLangId } from './codeLang';

const LANG_LOADERS: Record<Exclude<CodeLangId, 'plain'>, () => Promise<Extension>> = {
  php: () => import('@codemirror/lang-php').then((m) => m.php()),
  javascript: () => import('@codemirror/lang-javascript').then((m) => m.javascript({ jsx: true })),
  typescript: () =>
    import('@codemirror/lang-javascript').then((m) =>
      m.javascript({ jsx: true, typescript: true })
    ),
  html: () => import('@codemirror/lang-html').then((m) => m.html()),
  css: () => import('@codemirror/lang-css').then((m) => m.css()),
  json: () => import('@codemirror/lang-json').then((m) => m.json()),
  sql: () => import('@codemirror/lang-sql').then((m) => m.sql()),
  python: () => import('@codemirror/lang-python').then((m) => m.python()),
  yaml: () => import('@codemirror/lang-yaml').then((m) => m.yaml()),
  markdown: () => import('@codemirror/lang-markdown').then((m) => m.markdown()),
  shell: () =>
    Promise.all([
      import('@codemirror/language'),
      import('@codemirror/legacy-modes/mode/shell'),
    ]).then(([lang, mode]) => lang.StreamLanguage.define(mode.shell)),
  nginx: () =>
    Promise.all([
      import('@codemirror/language'),
      import('@codemirror/legacy-modes/mode/nginx'),
    ]).then(([lang, mode]) => lang.StreamLanguage.define(mode.nginx)),
  ini: () =>
    Promise.all([
      import('@codemirror/language'),
      import('@codemirror/legacy-modes/mode/properties'),
    ]).then(([lang, mode]) => lang.StreamLanguage.define(mode.properties)),
};

interface CodeEditorProps {
  value: string;
  onChange: (value: string) => void;
  language: CodeLangId;
  onSaveShortcut?: () => void;
}

export function CodeEditor({ value, onChange, language, onSaveShortcut }: CodeEditorProps) {
  const [extensions, setExtensions] = useState<Extension[]>([]);

  useEffect(() => {
    if (language === 'plain') {
      setExtensions([]);
      return;
    }
    let cancelled = false;
    LANG_LOADERS[language]()
      .then((ext) => {
        if (!cancelled) setExtensions([ext]);
      })
      .catch(() => {
        if (!cancelled) setExtensions([]);
      });
    return () => {
      cancelled = true;
    };
  }, [language]);

  return (
    <div
      className="min-h-[240px] flex-1 overflow-auto bg-[#0b101b] sm:h-[62vh] sm:min-h-[380px]"
      onKeyDown={(e) => {
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
          e.preventDefault();
          onSaveShortcut?.();
        }
      }}
    >
      <CodeMirror
        value={value}
        height="100%"
        theme={oneDark}
        extensions={extensions}
        onChange={onChange}
        basicSetup={{
          lineNumbers: true,
          highlightActiveLineGutter: true,
          highlightActiveLine: true,
          foldGutter: true,
          bracketMatching: true,
          closeBrackets: true,
          autocompletion: true,
          indentOnInput: true,
          tabSize: 2,
          searchKeymap: true,
        }}
        className="h-full text-xs"
      />
    </div>
  );
}
