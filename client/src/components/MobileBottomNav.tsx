import { FolderOpen, Home, Layers, Menu, Terminal } from 'lucide-react';
import type { NavTab } from '../types';

interface MobileBottomNavProps {
  activeTab: NavTab;
  onSelectTab: (tab: NavTab) => void;
  onOpenMenu: () => void;
  hasDevice: boolean;
}

const ITEMS: Array<{
  id: NavTab | 'menu';
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  requiresDevice?: boolean;
}> = [
  { id: 'fleet', label: 'Fleet', icon: Layers },
  { id: 'home', label: 'Home', icon: Home },
  { id: 'files', label: 'Files', icon: FolderOpen, requiresDevice: true },
  { id: 'terminal', label: 'Terminal', icon: Terminal, requiresDevice: true },
  { id: 'menu', label: 'Menu', icon: Menu },
];

export function MobileBottomNav({
  activeTab,
  onSelectTab,
  onOpenMenu,
  hasDevice,
}: MobileBottomNavProps) {
  return (
    <nav
      aria-label="Navigasi cepat mobile"
      className="fixed inset-x-0 bottom-0 z-30 border-t border-slate-800/90 bg-[#0d1424] pb-[env(safe-area-inset-bottom)] lg:hidden"
    >
      <div className="grid grid-cols-5">
        {ITEMS.map((item) => {
          const Icon = item.icon;
          const isMenu = item.id === 'menu';
          const isActive = !isMenu && activeTab === item.id;
          const disabled = Boolean(item.requiresDevice && !hasDevice);
          return (
            <button
              key={item.id}
              type="button"
              disabled={disabled}
              onClick={() => (isMenu ? onOpenMenu() : onSelectTab(item.id as NavTab))}
              className={`flex min-h-14 flex-col items-center justify-center gap-0.5 px-1 text-[10px] font-medium transition active:bg-slate-800/70 disabled:opacity-40 ${
                isActive ? 'text-cyan-400' : 'text-slate-400'
              }`}
            >
              <Icon className="h-5 w-5" />
              <span>{item.label}</span>
            </button>
          );
        })}
      </div>
    </nav>
  );
}
