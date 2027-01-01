export type CodeLangId =
  | 'plain'
  | 'php'
  | 'javascript'
  | 'typescript'
  | 'html'
  | 'css'
  | 'json'
  | 'sql'
  | 'python'
  | 'yaml'
  | 'markdown'
  | 'shell'
  | 'nginx'
  | 'ini';

export const CODE_LANG_OPTIONS: Array<{ id: CodeLangId; label: string }> = [
  { id: 'plain', label: 'Plain Text' },
  { id: 'php', label: 'PHP' },
  { id: 'javascript', label: 'JavaScript / JSX' },
  { id: 'typescript', label: 'TypeScript / TSX' },
  { id: 'html', label: 'HTML' },
  { id: 'css', label: 'CSS' },
  { id: 'json', label: 'JSON' },
  { id: 'sql', label: 'SQL' },
  { id: 'python', label: 'Python' },
  { id: 'yaml', label: 'YAML' },
  { id: 'markdown', label: 'Markdown' },
  { id: 'shell', label: 'Bash / Shell' },
  { id: 'nginx', label: 'Nginx Config' },
  { id: 'ini', label: 'ENV / INI / Conf' },
];

export function detectCodeLanguage(filePath: string): CodeLangId {
  const name = (filePath.split('/').pop() || '').toLowerCase();
  if (name === '.env' || name.startsWith('.env.') || name.endsWith('.env')) return 'ini';
  if (name.includes('nginx') || filePath.includes('/etc/nginx/')) return 'nginx';
  if (name === 'dockerfile' || name === '.bashrc' || name === '.profile') return 'shell';

  const ext = name.includes('.') ? name.split('.').pop() || '' : '';
  switch (ext) {
    case 'php':
    case 'phtml':
    case 'blade':
      return 'php';
    case 'js':
    case 'mjs':
    case 'cjs':
    case 'jsx':
      return 'javascript';
    case 'ts':
    case 'mts':
    case 'cts':
    case 'tsx':
      return 'typescript';
    case 'html':
    case 'htm':
    case 'xml':
    case 'svg':
      return 'html';
    case 'css':
    case 'scss':
      return 'css';
    case 'json':
      return 'json';
    case 'sql':
      return 'sql';
    case 'py':
      return 'python';
    case 'yml':
    case 'yaml':
      return 'yaml';
    case 'md':
    case 'markdown':
      return 'markdown';
    case 'sh':
    case 'bash':
    case 'zsh':
      return 'shell';
    case 'conf':
      return filePath.includes('nginx') ? 'nginx' : 'ini';
    case 'ini':
    case 'cfg':
    case 'properties':
    case 'service':
    case 'timer':
    case 'socket':
      return 'ini';
    default:
      return 'plain';
  }
}
