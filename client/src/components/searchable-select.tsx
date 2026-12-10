import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

interface Option {
  value: string;
  label: string;
}

interface SearchableSelectProps {
  value: string;
  placeholder: string;
  options: Option[];
  onChange: (value: string) => void;
}

export default function SearchableSelect({ value, placeholder, options, onChange }: SearchableSelectProps) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const triggerRef = useRef<HTMLButtonElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const dropdownRef = useRef<HTMLDivElement>(null);
  const [dropdownStyle, setDropdownStyle] = useState<React.CSSProperties>({});

  const selectedLabel = options.find((o) => o.value === value)?.label || '';

  const filtered = useMemo(() => {
    if (!search) return options;
    const q = search.toLowerCase();
    return options.filter((o) => o.label.toLowerCase().includes(q));
  }, [options, search]);

  const close = () => {
    setOpen(false);
    setSearch('');
  };

  const select = (optionValue: string) => {
    onChange(optionValue);
    close();
  };

  useEffect(() => {
    if (!open) return;
    const handler = (e: MouseEvent) => {
      const target = e.target as Node;
      if (dropdownRef.current?.contains(target)) return;
      if (triggerRef.current?.contains(target)) return;
      close();
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [open]);

  const toggle = () => {
    if (!open && triggerRef.current) {
      const rect = triggerRef.current.getBoundingClientRect();
      // Position dropdown below trigger, within viewport
      const spaceBelow = window.innerHeight - rect.bottom;
      const spaceAbove = rect.top;
      const top = spaceBelow >= 220 || spaceBelow >= spaceAbove
        ? rect.bottom + 2
        : rect.top - 222;
      setDropdownStyle({
        position: 'fixed',
        top,
        left: rect.left,
        width: rect.width,
        zIndex: 9999,
      });
    }
    setOpen(!open);
    if (!open) setTimeout(() => inputRef.current?.focus(), 30);
  };

  return (
    <div className="ms-searchable-select">
      <button
        ref={triggerRef}
        type="button"
        className="ms-searchable-trigger"
        onClick={toggle}
      >
        <span className={selectedLabel ? '' : 'ms-searchable-placeholder'}>
          {selectedLabel || placeholder}
        </span>
        <span className="ms-searchable-arrow" />
      </button>
      {open && createPortal(
        <div ref={dropdownRef} className="ms-searchable-dropdown" style={dropdownStyle}>
          <div className="ms-searchable-search-row">
            <input
              ref={inputRef}
              className="ms-searchable-search-input"
              value={search}
              placeholder="输入名称搜索..."
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
          <div className="ms-searchable-list">
            <button type="button" className="ms-searchable-item ms-searchable-clear" onClick={() => select('')}>
              全部{placeholder.replace(/^全部/, '')}
            </button>
            {filtered.map((opt) => (
              <button
                key={opt.value}
                type="button"
                className={'ms-searchable-item' + (opt.value === value ? ' ms-searchable-selected' : '')}
                onClick={() => select(opt.value)}
              >
                {opt.label}
              </button>
            ))}
            {!filtered.length && <div className="ms-searchable-empty">无匹配结果</div>}
          </div>
        </div>,
        document.body
      )}
    </div>
  );
}
