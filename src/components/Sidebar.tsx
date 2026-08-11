'use client';

import { useState } from 'react';

function Icon({ d }: { d: string }) {
  return (
    <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
      <path d={d} />
    </svg>
  );
}

const PATHS = {
  pencil: 'M12 20h9M16.5 3.5a2.1 2.1 0 013 3L7 19l-4 1 1-4z',
  agent: 'M4 4h16v16H4zM9 10h.01M15 10h.01M9 15h6',
  plugin: 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z',
  clock: 'M12 21a9 9 0 100-18 9 9 0 000 18zM12 7v5l3 2',
  book: 'M4 5a2 2 0 012-2h13v18H6a2 2 0 01-2-2zM9 3v18',
  plus: 'M12 5v14M5 12h14',
  search: 'M11 19a8 8 0 100-16 8 8 0 000 16zM21 21l-4.3-4.3',
  panel: 'M4 4h16v16H4zM10 4v16',
};

export interface TaskStub {
  id: string;
  title: string;
}

/** "ada@x.com" -> "AD" */
function initials(email: string) {
  const name = email.split('@')[0] ?? '';
  const parts = name.split(/[._-]+/).filter(Boolean);
  const letters = parts.length > 1 ? `${parts[0][0]}${parts[1][0]}` : name.slice(0, 2);
  return letters.toUpperCase() || '?';
}

export default function Sidebar({
  tasks,
  activeId,
  loading,
  email,
  onNew,
  onSelect,
  onSignOut,
}: {
  tasks: TaskStub[];
  activeId: string | null;
  loading?: boolean;
  email: string;
  onNew: () => void;
  onSelect: (id: string) => void;
  onSignOut: () => void;
}) {
  const [collapsed, setCollapsed] = useState(false);

  return (
    <aside className={collapsed ? 'sidebar collapsed' : 'sidebar'}>
      <div className="brand">
        <span className="brand-mark">m</span>
        <span className="brand-name">miniManus</span>
        <button
          className="icon-btn"
          style={{ marginLeft: 'auto' }}
          onClick={() => setCollapsed((c) => !c)}
          aria-label="Toggle sidebar"
        >
          <Icon d={PATHS.panel} />
        </button>
      </div>

      <button className="navitem active" onClick={onNew}>
        <Icon d={PATHS.pencil} />
        <span className="label">New task</span>
      </button>
      <button className="navitem">
        <Icon d={PATHS.agent} />
        <span className="label">Agent</span>
      </button>
      <button className="navitem">
        <Icon d={PATHS.plugin} />
        <span className="label">Plugins</span>
      </button>
      <button className="navitem">
        <Icon d={PATHS.clock} />
        <span className="label">Scheduled</span>
      </button>
      <button className="navitem">
        <Icon d={PATHS.book} />
        <span className="label">Library</span>
      </button>

      <div className="sect">Tasks</div>
      <div className={loading ? 'tasklist loading' : 'tasklist'}>
        {tasks.length === 0 && (
          <div style={{ padding: '4px 9px', fontSize: 12.5, color: 'var(--faint)' }}>
            <span className="label">{loading ? 'Loading…' : 'No tasks yet'}</span>
          </div>
        )}
        {tasks.map((t) => (
          <button
            key={t.id}
            className={t.id === activeId ? 'taskitem active' : 'taskitem'}
            onClick={() => onSelect(t.id)}
            title={t.title}
          >
            {t.title}
          </button>
        ))}
      </div>

      <div className="sidebar-foot">
        <span className="avatar">{initials(email)}</span>
        <span
          className="label"
          style={{ fontSize: 13, overflow: 'hidden', textOverflow: 'ellipsis' }}
          title={email}
        >
          {email}
        </span>
        <button className="signout label" onClick={onSignOut} title="Sign out">
          Sign out
        </button>
      </div>
    </aside>
  );
}
