import { useLayoutEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Menu } from 'lucide-react';
import { useAppState } from '../context/AppStateContext.jsx';
import { useDashboard } from '../context/DashboardContext.jsx';
import { formatDisplayName } from '../utils/formatting.js';
import SnippetUpgrade from './SnippetUpgrade.jsx';
import SearchButton from './SearchButton.jsx';
import logoSvg from '/favicon.svg';
import { shellQuery } from '../utils/shell.js';

export default function Header() {
  const { state } = useAppState();
  const { toggleSidebar } = useDashboard();
  const [container, setContainer] = useState(null);

  useLayoutEffect(() => {
    const el = shellQuery('.header');
    if (el) {
      el.innerHTML = '';
      setContainer(el);
    }
  }, []);

  if (!container || !state) return null;

  return createPortal(
    <>
      <div className="flex items-center gap-3">
        <button
          className="w-9 h-9 flex items-center justify-center border-none bg-transparent text-muted cursor-pointer rounded-[6px] transition-all duration-normal text-lg hover:text-text hover:bg-bg-hover"
          title="Toggle sidebar"
          onClick={toggleSidebar}
        >
          <Menu size={18} />
        </button>
        <span className="header-logo">
          <img src={logoSvg} alt="FlowBoard" />
        </span>
        <div className="header-brand">
          <div className="header-title">FlowBoard</div>
          <div className="header-subtitle">Project Management</div>
        </div>
      </div>
      <div className="flex items-center gap-2.5 min-w-0" id="headerRight">
        <SearchButton projects={state.projects} />
        <SnippetUpgrade />
        {state.viewedProject ? (
          <span className="header-viewed text-[13px] tracking-[0.02em]" title={formatDisplayName(state.viewedProject, state.projects)}>
            <span className="text-muted font-normal mr-1">Project:</span>
            <span className="font-semibold text-text-strong">
              {formatDisplayName(state.viewedProject, state.projects)}
            </span>
          </span>
        ) : (
          <span className="text-[13px] text-muted tracking-[0.02em]">
            No active project
          </span>
        )}
      </div>
    </>,
    container
  );
}
