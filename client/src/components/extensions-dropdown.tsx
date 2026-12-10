import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

interface ExtensionGroup {
  label: string;
  extensions: string[];
}

const EXTENSION_GROUPS: ExtensionGroup[] = [
  { label: 'NX', extensions: ['.prt'] },
  { label: 'SolidWorks', extensions: ['.sldprt', '.sldasm', '.slddrw'] },
  { label: 'Creo', extensions: ['.prt', '.asm', '.drw'] },
];

interface ExtensionsDropdownProps {
  value: string;
  onChange: (value: string) => void;
}

export default function ExtensionsDropdown({ value, onChange }: ExtensionsDropdownProps) {
  const [open, setOpen] = useState(false);
  const [customOpen, setCustomOpen] = useState(false);
  const [customText, setCustomText] = useState('');
  const triggerRef = useRef<HTMLButtonElement>(null);
  const dropdownRef = useRef<HTMLDivElement>(null);
  const [dropdownStyle, setDropdownStyle] = useState<React.CSSProperties>({});

  const selected = useMemo(() => {
    return value ? value.split(',').map((s) => s.trim()).filter(Boolean) : [];
  }, [value]);

  const toggleExtension = (ext: string) => {
    const set = new Set(selected);
    if (set.has(ext)) set.delete(ext);
    else set.add(ext);
    onChange(Array.from(set).join(','));
  };

  const toggleGroup = (group: ExtensionGroup) => {
    const set = new Set(selected);
    const allSelected = group.extensions.every((ext) => set.has(ext));
    if (allSelected) {
      group.extensions.forEach((ext) => set.delete(ext));
    } else {
      group.extensions.forEach((ext) => set.add(ext));
    }
    onChange(Array.from(set).join(','));
  };

  const addCustom = () => {
    const newExts = customText.split(',').map((s) => s.trim()).filter((s) => s.startsWith('.')).map((s) => s.toLowerCase());
    if (!newExts.length) return;
    const set = new Set(selected);
    newExts.forEach((ext) => set.add(ext));
    onChange(Array.from(set).join(','));
    setCustomText('');
  };

  const close = () => {
    setOpen(false);
    setCustomOpen(false);
  };

  useEffect(() => {
    if (!open) return;
    const handler = (e: MouseEvent) => {
      if (dropdownRef.current?.contains(e.target as Node)) return;
      if (triggerRef.current?.contains(e.target as Node)) return;
      close();
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [open]);

  const toggle = () => {
    if (!open && triggerRef.current) {
      const rect = triggerRef.current.getBoundingClientRect();
      const spaceBelow = window.innerHeight - rect.bottom;
      setDropdownStyle({
        position: 'fixed',
        top: spaceBelow >= 320 || spaceBelow >= rect.top ? rect.bottom + 2 : rect.top - 322,
        left: rect.left,
        width: Math.max(rect.width, 320),
        zIndex: 9999,
      });
    }
    setOpen(!open);
  };

  return (
    <div className="ms-extensions-select">
      <button ref={triggerRef} type="button" className="ms-extensions-trigger" onClick={toggle}>
        <span className={selected.length ? '' : 'ms-extensions-placeholder'}>
          {selected.length ? selected.join(', ') : '选择允许的文件类型'}
        </span>
        <span className="ms-searchable-arrow" />
      </button>
      {open && createPortal(
        <div ref={dropdownRef} className="ms-extensions-dropdown" style={dropdownStyle}>
          {EXTENSION_GROUPS.map((group) => {
            const allSelected = group.extensions.every((ext) => selected.includes(ext));
            const someSelected = group.extensions.some((ext) => selected.includes(ext));
            return (
              <div key={group.label} className="ms-extensions-group">
                <label className="ms-extensions-group-label" onClick={() => toggleGroup(group)}>
                  <span className={'ms-extensions-checkbox' + (allSelected ? ' ms-extensions-checked' : someSelected ? ' ms-extensions-partial' : '')} />
                  <strong>{group.label}</strong>
                  <span className="ms-extensions-group-exts">{group.extensions.join(', ')}</span>
                </label>
              </div>
            );
          })}
          <div className="ms-extensions-custom-section">
            <label className="ms-extensions-group-label" onClick={() => { setCustomOpen(!customOpen); if (!customOpen) setTimeout(() => document.getElementById('ms-custom-ext-input')?.focus(), 30); }}>
              <span className={'ms-extensions-checkbox' + (customOpen ? ' ms-extensions-checked' : '')} />
              <strong>自定义</strong>
            </label>
            {customOpen && (
              <div className="ms-extensions-custom-row">
                <input
                  id="ms-custom-ext-input"
                  value={customText}
                  placeholder="输入后缀，逗号隔开，如 .stp,.igs"
                  onChange={(e) => setCustomText(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addCustom(); } }}
                />
                <button type="button" className="ms-primary" onClick={addCustom}>添加</button>
              </div>
            )}
          </div>
        </div>,
        document.body
      )}
    </div>
  );
}
