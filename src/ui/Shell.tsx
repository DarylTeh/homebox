import { useEffect, useRef, useState } from 'react';
import { Link, NavLink, Outlet, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { backend } from '../data/backend';
import { redo, undo, useStore } from '../data/store';
import { useHouse, useList } from '../data/hooks';
import { isOut } from '../domain/search';
import { Icon } from './common';

function SyncStatus() {
  const online = useStore((s) => s.online);
  const link = useStore((s) => s.link);
  const pending = useStore((s) => s.pending);
  if (!backend().cloud) {
    return (
      <span className="sync" title="Data is stored in this browser only. Configure the cloud backend to share and sync.">
        <i className="dot off" /> <span className="sr-only">Storage: </span>This device
      </span>
    );
  }
  const offline = !online || link === 'offline';
  const text = offline ? (pending ? `Offline · ${pending} to send` : 'Offline') : pending ? `Syncing ${pending}…` : link === 'connected' ? 'Synced' : 'Connecting…';
  return (
    <span className="sync" role="status" aria-live="polite">
      <i className={`dot${offline ? ' off' : pending || link !== 'connected' ? ' warn' : ''}`} /> {text}
    </span>
  );
}

function GlobalSearch({ locked, root }: { locked: boolean; root: string }) {
  const navigate = useNavigate();
  const loc = useLocation();
  const [params] = useSearchParams();
  const onHome = /\/home$/.test(loc.pathname);
  const [q, setQ] = useState(onHome ? params.get('q') ?? '' : '');
  const ref = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!onHome) setQ('');
    else setQ(params.get('q') ?? '');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onHome, params.get('q')]);

  // "/" focuses search from anywhere, like most apps.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (e.key === '/' && !/INPUT|TEXTAREA|SELECT/.test(t.tagName) && !t.isContentEditable) {
        e.preventDefault();
        ref.current?.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const go = (value: string) => {
    setQ(value);
    navigate(`${root}/home${value ? `?q=${encodeURIComponent(value)}` : ''}`, { replace: onHome });
  };

  return (
    <form className="searchbar" role="search" onSubmit={(e) => { e.preventDefault(); go(q); ref.current?.blur(); }}>
      <Icon name="search" size={18} />
      <input
        ref={ref}
        className="input"
        type="search"
        value={q}
        disabled={locked}
        placeholder={locked ? 'Finish setup to search' : 'Find an item, room or storage'}
        aria-label="Search the house"
        onChange={(e) => go(e.target.value)}
      />
    </form>
  );
}

export function Shell() {
  const house = useHouse()!;
  const items = useList('item');
  const complete = house.setup.status === 'complete';
  const out = items.filter(isOut).length;
  const canUndo = useStore((s) => s.undoStack.length > 0);
  const canRedo = useStore((s) => s.redoStack.length > 0);
  const loc = useLocation();
  const flush = /\/home$/.test(loc.pathname);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (/INPUT|TEXTAREA/.test(t.tagName)) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) redo();
        else undo();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Absolute paths: relative ones resolve against the splat route and would nest.
  const root = `/h/${house.id}`;
  const item = (to: string, icon: string, label: string, locked = false, count = 0) => (
    <NavLink
      to={`${root}/${to}`}
      className={({ isActive }) => `${isActive ? 'active' : ''}${locked ? ' locked' : ''}`}
      aria-disabled={locked}
      title={locked ? 'Available once house setup is complete' : undefined}
      onClick={(e) => locked && e.preventDefault()}
    >
      <Icon name={locked ? 'lock' : icon} />
      <span>{label}</span>
      {count > 0 && <span className="count" aria-label={`${count} to restock`}>{count}</span>}
    </NavLink>
  );

  return (
    <div className="shell">
      <header className="topbar">
        <Link to="/" className="brand" aria-label="HomeBox — all houses">
          <Icon name="box" size={22} />
          <span className="house-name">{house.name}</span>
        </Link>
        <GlobalSearch locked={!complete} root={root} />
        {/* Only shown when there is something to undo or redo, to keep the bar quiet. */}
        {canUndo && <button className="btn ghost icon sm" onClick={undo} aria-label="Undo" title="Undo (Ctrl+Z)"><Icon name="undo" size={18} /></button>}
        {canRedo && <button className="btn ghost icon sm" onClick={redo} aria-label="Redo" title="Redo (Ctrl+Shift+Z)"><Icon name="redo" size={18} /></button>}
        <SyncStatus />
      </header>
      <div className="body">
        <nav className="nav" aria-label="Main">
          {!complete && item('setup', 'ruler', 'Setup')}
          {item('home', 'home', 'House', !complete)}
          {item('inventory', 'box', 'Inventory', !complete)}
          {item('restock', 'cart', 'Restock', !complete, out)}
          {item('sharing', 'users', 'Share')}
          {item('settings', 'gear', 'Settings')}
        </nav>
        <main className={`main${flush ? ' flush' : ''}`}>
          <Outlet />
        </main>
      </div>
    </div>
  );
}
