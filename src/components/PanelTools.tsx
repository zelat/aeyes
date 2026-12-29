import { useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Ellipsis, Radar, RotateCcw, Search } from 'lucide-react';
import { Modal } from './ui';

/** DSH 主面板只保留一个标题区，通用操作随当前页面一起显示。 */
export function PanelTools({ reset }: { reset: () => void }) {
  const navigate = useNavigate();
  const [searching, setSearching] = useState(false);
  const [query, setQuery] = useState('');
  const searchButton = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDetailsElement>(null);
  const closeSearch = () => {
    setSearching(false);
    searchButton.current?.focus();
  };

  return (
    <div className="panel-tools" onKeyDown={event => {
      if (event.key !== 'Escape') return;
      if (searching) closeSearch();
      if (menu.current?.open) {
        menu.current.open = false;
        menu.current.querySelector('summary')?.focus();
      }
    }}>
      <button ref={searchButton} className="icon-btn" aria-label="搜索资产" title="搜索资产"
        onClick={() => setSearching(true)}>
        <Search size={16} />
      </button>
      <details ref={menu} onBlur={event => {
        if (!event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false;
      }}>
        <summary className="icon-btn" title="更多操作" aria-label="更多操作"><Ellipsis size={17} /></summary>
        <div className="panel-menu">
          <span><Radar size={14} /> 实时探测 · 最近 24 小时</span>
          <button className="btn btn-ghost" onClick={() => {
            if (menu.current) menu.current.open = false;
            reset();
          }}>
            <RotateCcw size={14} /> 恢复初始资产数据
          </button>
        </div>
      </details>
      {searching && (
        <Modal title="搜索资产" small onClose={closeSearch}>
          <form onSubmit={event => {
            event.preventDefault();
            closeSearch();
            const value = query.trim();
            navigate(value ? '/assets?q=' + encodeURIComponent(value) : '/assets');
          }}>
            <input className="filter-input" autoFocus type="search" value={query}
              aria-label="搜索资产、域名、IP 或端口" placeholder="搜索资产、域名、IP 或端口…"
              onChange={event => setQuery(event.target.value)} />
            <button className="btn btn-primary" type="submit">搜索</button>
          </form>
        </Modal>
      )}
    </div>
  );
}
