import React, { useEffect, useMemo, useRef, useState } from 'react';
import { logger } from '@lark-apaas/client-toolkit/logger';
import { BookOpen, ChevronDown, ClipboardPaste, Copy, Database, Download, FolderSync, FolderTree, History, KeyRound, PanelLeftClose, PanelLeftOpen, Pencil, Plus, RadioTower, RefreshCw, Search, Settings, Shield, Trash2, Upload, Users, X } from 'lucide-react';
import * as Popover from '@radix-ui/react-popover';
import * as XLSX from 'xlsx';
import { ensureRuntimeLogin, modelSyncApi } from '../../api';
import { searchUserInfoToUser, searchUsers, UserSelect, type User as EnterpriseUser } from '../../components/business-ui/user-select';
import SearchableSelect from '../../components/searchable-select';
import ExtensionsDropdown from '../../components/extensions-dropdown';
import desktopLogo from '../../assets/desktop_logo.png';
import { normalizeEnterpriseUserName, parseBulkUserNames } from './bulkUserImport';
import { enabledUploaderCandidates, filterSubsystemsBySystem, parseProjectConfigRows, type ParsedProjectConfig } from './projectConfigImport';
import { MODEL_NUMBER_RE } from '../../../../shared/model-number';
import { readNumberTarget } from './numberTarget';
import type { AllocateModelNumbersRequest } from '../../../../shared/api.interface';
import { createTaskWorkbook, taskExportFilename } from './modelManageExport';
import { useDragAutoScroll } from './useDragAutoScroll';

type Tab = 'numbers' | 'upload' | 'records' | 'modelManage' | 'config' | 'users' | 'ops' | 'help';

const modelTypes = [
  { value: 'part', label: 'P（正式件-零件）' },
  { value: 'assembly', label: 'A（正式件-装配体）' },
  { value: 'trial', label: 'S（试制件）' },
];

function displayError(error: any) {
  return error?.response?.data?.error?.message || error?.response?.data?.message || error?.message || '操作失败';
}

function asArray<T>(value: T[] | undefined): T[] {
  return Array.isArray(value) ? value : [];
}

function useEscapeClose(active: boolean, onClose: () => void) {
  const closeRef = useRef(onClose);
  useEffect(() => {
    closeRef.current = onClose;
  }, [onClose]);
  useEffect(() => {
    if (!active) return undefined;
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      closeRef.current();
    };
    window.addEventListener('keydown', handleEscape, true);
    return () => window.removeEventListener('keydown', handleEscape, true);
  }, [active]);
}

async function localAgentRequest(path: string, init?: RequestInit) {
  const response = await fetch(`http://127.0.0.1:39645${path}`, {
    ...init,
    headers: {
      'content-type': 'application/json',
      ...(init?.headers || {}),
    },
  });
  const json = await response.json().catch(() => ({}));
  if (!response.ok || json?.ok === false) {
    throw new Error(json?.error || `本机 Agent 请求失败：HTTP ${response.status}`);
  }
  return json;
}

function uploaderScopeKey(systemId: string, subsystemId?: string | null) {
  return subsystemId ? `subsystem:${subsystemId}` : `system:${systemId}:000`;
}

function formatTime(value: unknown): string {
  if (!value) return '-';
  const date = new Date(String(value));
  if (Number.isNaN(date.getTime())) return String(value);
  return date.toLocaleString('zh-CN', { hour12: false });
}

function formatModelVersion(value: unknown): string {
  const sequence = Number(value);
  if (!Number.isInteger(sequence) || sequence < 1) return '-';
  return `${Math.floor((sequence - 1) / 10) + 1}.${(sequence - 1) % 10}`;
}

function downloadWorkbook(workbook: XLSX.WorkBook, filename: string) {
  XLSX.writeFile(workbook, filename);
}

function createNumberHistoryWorkbook(rows: any[]) {
  const headers = ['序号', '项目', '系统', '子系统', '类型', '模型号', '文件名', '创建时间', '创建人'];
  const values = rows.map((row, idx) => [
    idx + 1,
    row.project || '',
    row.system || '',
    row.subsystem || '',
    row.type || '',
    row.modelNumber || '',
    row.fileName || '未占用/未上传',
    row.createdAt ? formatTime(row.createdAt) : '',
    row.createdBy || '',
  ]);
  const wb = XLSX.utils.book_new();
  const sheet = XLSX.utils.aoa_to_sheet([headers, ...values]);
  sheet['!cols'] = [{ wch: 8 }, { wch: 18 }, { wch: 18 }, { wch: 18 }, { wch: 16 }, { wch: 26 }, { wch: 32 }, { wch: 22 }, { wch: 16 }];
  XLSX.utils.book_append_sheet(wb, sheet, '模型号生成记录');
  return wb;
}

function exportStamp() {
  return new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
}

export default function ModelSyncApp() {
  const [tab, setTab] = useState<Tab>('numbers');
  const [mountedTabs, setMountedTabs] = useState<Set<Tab>>(() => new Set(['numbers']));
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [data, setData] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [message, setMessage] = useState<React.ReactNode>('');
  const persistRef = useRef(false);
  const modelManageExportRef = useRef<(() => void) | null>(null);

  const setMsg = (text: React.ReactNode, persist = false) => {
    setMessage(text);
    persistRef.current = persist;
  };

  useEffect(() => {
    if (!message) {
      persistRef.current = false;
      return undefined;
    }
    if (persistRef.current) return undefined;
    const timer = window.setTimeout(() => setMessage(''), 4500);
    return () => window.clearTimeout(timer);
  }, [message]);

  const refresh = async () => {
    setLoading(true);
    try {
      setData(await modelSyncApi.dashboard());
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (ensureRuntimeLogin()) return;
    refresh().catch((error) => setMsg(displayError(error), true));
  }, []);

  useEffect(() => {
    if (!data?.user) return undefined;
    let active = true;
    const heartbeat = async () => {
      try {
        const [cloudStatus, localStatus] = await Promise.all([
          modelSyncApi.agentStatus(),
          localAgentRequest('/status'),
        ]);
        if (!active || String(localStatus.ownerUserId || '') !== String(cloudStatus.ownerKey || '')) return;
        await modelSyncApi.localAgentHeartbeat({
          agentId: localStatus.agentId,
          ownerUserId: localStatus.ownerUserId,
          ownerName: localStatus.ownerName,
          version: localStatus.version,
          capabilities: asArray<string>(localStatus.capabilities),
        });
      } catch {
        // Agent availability is surfaced in the upload panel; global heartbeat stays silent.
      }
    };
    void heartbeat();
    const timer = window.setInterval(heartbeat, 25_000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [data?.user?.id]);

  const user = data?.user;
  const isAdmin = user?.role === 'Admin' || user?.role === 'Superadmin';
  const isSuper = user?.role === 'Superadmin';

  const tabs = [
    { id: 'numbers', label: '模型号生成', icon: KeyRound, show: true },
    { id: 'upload', label: '模型上传/下载', icon: FolderSync, show: true },
    { id: 'records', label: '记录查询', icon: History, show: true },
    { id: 'modelManage', label: '模型号管理', icon: Database, show: true },
    { id: 'config', label: '项目配置', icon: FolderTree, show: isAdmin },
    { id: 'users', label: '用户管理', icon: Users, show: isSuper },
    { id: 'ops', label: '系统运维', icon: RadioTower, show: isSuper },
    { id: 'help', label: '使用说明', icon: BookOpen, show: true },
  ].filter((item) => item.show) as Array<{ id: Tab; label: string; icon: any; show: boolean }>;

  const switchTab = (nextTab: Tab) => {
    setMessage('');
    persistRef.current = false;
    setMountedTabs((prev) => new Set(prev).add(nextTab));
    setTab(nextTab);
  };

  useEffect(() => {
    if (!data || tabs.some((item) => item.id === tab)) return;
    const nextTab = tabs[0]?.id || 'numbers';
    setMountedTabs((prev) => new Set(prev).add(nextTab));
    setTab(nextTab);
  }, [data?.user?.role, tab]);

  if (!data) {
    return (
      <div className="ms-shell">
        <div className="ms-loading">{message || (loading ? '加载模型同步管理系统...' : '正在确认登录状态，请稍候...')}</div>
      </div>
    );
  }

  return (
    <div className={`ms-shell${sidebarCollapsed ? ' sidebar-collapsed' : ''}`}>
      <aside className="ms-sidebar">
        <div className="ms-brand">
          <img src={desktopLogo} alt="" style={{ width: '48px', height: '48px' }} />
          <div>
            <h1>模型同步管理系统</h1>
          </div>
        </div>
        <button className="ms-sidebar-collapse" type="button" onClick={() => setSidebarCollapsed((value) => !value)} title={sidebarCollapsed ? '展开侧边栏' : '收起侧边栏'}>
          {sidebarCollapsed ? <PanelLeftOpen size={18} /> : <PanelLeftClose size={18} />}
          <span>{sidebarCollapsed ? '展开' : '收起'}</span>
        </button>
        <div className="ms-user">
          <Shield size={18} />
          <span>{user?.displayName || '当前用户'}</span>
          <b>{user?.role}</b>
        </div>
        <nav>
          {tabs.map((item) => {
            const Icon = item.icon;
            return (
              <button key={item.id} className={tab === item.id ? 'active' : ''} onClick={() => switchTab(item.id)} title={item.label}>
                <Icon size={18} />
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>
      </aside>

      <main className="ms-main">
        <header className="ms-header">
          <div>
            <h2>{tabs.find((item) => item.id === tab)?.label}</h2>
          </div>
          {message && <div className="ms-toast" role="status" aria-live="polite">{message}</div>}
          <div className="ms-header-actions">
            {tab === 'modelManage' && <button className="ms-secondary ms-icon-button" onClick={() => modelManageExportRef.current?.()}><Download size={16} />导出</button>}
            <button className="ms-secondary ms-icon-button" onClick={() => refresh().then(() => setMsg('数据已刷新')).catch((error) => setMsg(displayError(error), true))}><RefreshCw size={16} />刷新</button>
          </div>
        </header>
        {mountedTabs.has('numbers') && <div style={{ display: tab === 'numbers' ? 'block' : 'none' }}><NumberPanel data={data} refresh={refresh} setMessage={setMsg} /></div>}
        {mountedTabs.has('upload') && <div style={{ display: tab === 'upload' ? 'block' : 'none' }}><UploadPanel data={data} refresh={refresh} setMessage={setMsg} /></div>}
        {mountedTabs.has('records') && <div style={{ display: tab === 'records' ? 'block' : 'none' }}><RecordsPanel data={data} setMessage={setMsg} /></div>}
        {mountedTabs.has('modelManage') && <div style={{ display: tab === 'modelManage' ? 'block' : 'none' }}><ModelManagePanel data={data} setMessage={setMsg} exportRef={modelManageExportRef} /></div>}
        {mountedTabs.has('config') && <div style={{ display: tab === 'config' ? 'block' : 'none' }}><ConfigPanel data={data} refresh={refresh} setMessage={setMsg} /></div>}
        {mountedTabs.has('users') && <div style={{ display: tab === 'users' ? 'block' : 'none' }}><UsersPanel data={data} refresh={refresh} setMessage={setMsg} /></div>}
        {mountedTabs.has('ops') && <div style={{ display: tab === 'ops' ? 'block' : 'none' }}><OpsPanel data={data} refresh={refresh} setMessage={setMsg} /></div>}
        {mountedTabs.has('help') && <div style={{ display: tab === 'help' ? 'block' : 'none' }}><HelpPanel data={data} /></div>}
      </main>
    </div>
  );
}
function TargetSelectors({ data, value, onChange, uploadUserId }: any) {
  const assignments = uploadUserId
    ? asArray<any>(data?.subsystemUploaders).filter((item) => item.userId === uploadUserId)
    : [];
  const allowedSystemIds = new Set(assignments.map((item) => item.systemId));
  const allSystems = asArray<any>(data?.systems);
  const allowedProjectIds = new Set(allSystems.filter((item) => allowedSystemIds.has(item.id)).map((item) => item.projectId));
  const projects = asArray<any>(data?.projects).filter((p) => p.isActive !== false && (!uploadUserId || allowedProjectIds.has(p.id)));
  const systems = allSystems.filter((s) => s.projectId === value.projectId && s.isActive !== false && (!uploadUserId || allowedSystemIds.has(s.id)));
  const allowedSubsystemIds = new Set(assignments.filter((item) => item.subsystemId).map((item) => item.subsystemId));
  const systemLevelAllowed = !uploadUserId || assignments.some((item) => item.systemId === value.systemId && !item.subsystemId);
  const subsystems = asArray<any>(data?.subsystems).filter((s) => s.systemId === value.systemId && s.isActive !== false && (!uploadUserId || allowedSubsystemIds.has(s.id)));
  const handleSubChange = (raw: string) => {
    onChange({ ...value, subsystemId: raw });
  };
  return (
    <div className="ms-grid-3">
      <label>项目
        <select name="projectId" value={value.projectId || ''} onChange={(e) => onChange({ ...value, projectId: e.target.value, systemId: '', subsystemId: '' })}>
          <option value="">请选择</option>
          {projects.map((p) => <option key={p.id} value={p.id}>{p.code}（{p.name}）</option>)}
        </select>
      </label>
      <label>系统
        <select name="systemId" value={value.systemId || ''} onChange={(e) => onChange({ ...value, systemId: e.target.value, subsystemId: '' })}>
          <option value="">请选择</option>
          {systems.map((s) => <option key={s.id} value={s.id}>{s.code}（{s.name}）</option>)}
        </select>
      </label>
      <label>子系统
        <select name="subsystemId" value={value.subsystemId || ''} onChange={(e) => handleSubChange(e.target.value)}>
          <option value="">请选择</option>
          {systemLevelAllowed && <option value="__system__">000（系统级）</option>}
          {subsystems.map((s) => <option key={s.id} value={s.id}>{s.code}（{s.name}）</option>)}
        </select>
      </label>
    </div>
  );
}
function HistoryFilters({ data, value, onChange, personKey, personLabel }: any) {
  const projects = asArray<any>(data?.projects).filter((p) => p.isActive !== false);
  const systems = asArray<any>(data?.systems).filter((s) => (!value.projectId || s.projectId === value.projectId) && s.isActive !== false);
  const subsystems = asArray<any>(data?.subsystems).filter((s) => (!value.systemId || s.systemId === value.systemId) && s.isActive !== false);
  const personOptions = useMemo(() =>
    asArray<any>(data?.users).filter((u) => u.enabled !== false).map((u) => ({ value: String(u.displayName), label: String(u.displayName) }))
  , [data?.users]);
  const handleSubFilterChange = (raw: string) => {
    onChange({ ...value, subsystemId: raw });
  };
  return (
    <div className="ms-history-filters">
      <label>项目
        <select value={value.projectId || ''} onChange={(e) => onChange({ ...value, projectId: e.target.value, systemId: '', subsystemId: '' })}>
          <option value="">全部项目</option>
          {projects.map((p) => <option key={p.id} value={p.id}>{p.code}（{p.name}）</option>)}
        </select>
      </label>
      <label>系统
        <select value={value.systemId || ''} onChange={(e) => onChange({ ...value, systemId: e.target.value, subsystemId: '' })}>
          <option value="">全部系统</option>
          {systems.map((s) => <option key={s.id} value={s.id}>{s.code}（{s.name}）</option>)}
        </select>
      </label>
      <label>子系统
        <select value={value.subsystemId || ''} onChange={(e) => handleSubFilterChange(e.target.value)}>
          <option value="">全部子系统</option>
          <option value="__system__">000（系统级）</option>
          {subsystems.map((s) => <option key={s.id} value={s.id}>{s.code}（{s.name}）</option>)}
        </select>
      </label>
      {personKey && (
        <label>{personLabel}
          <SearchableSelect
            value={value[personKey] || ''}
            placeholder={`全部${personLabel}`}
            options={personOptions}
            onChange={(v) => onChange({ ...value, [personKey]: v })}
          />
        </label>
      )}
    </div>
  );
}

function NumberPanel({ data, refresh, setMessage }: any) {
  const [target, setTarget] = useState<any>({});
  const targetFormRef = useRef<HTMLFormElement>(null);
  const allocatingRef = useRef(false);
  const [allocating, setAllocating] = useState(false);
  const [modelType, setModelType] = useState<AllocateModelNumbersRequest['modelType']>('part');
  const [count, setCount] = useState('1');
  const [numbers, setNumbers] = useState<string[]>([]);
  const [historyFilters, setHistoryFilters] = useState<any>({});
  const [historyLimit, setHistoryLimit] = useState(100);
  const [historyRows, setHistoryRows] = useState<any[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [localStatus, setLocalStatus] = useState('');
  const [statusTimer, setStatusTimer] = useState<ReturnType<typeof setTimeout> | null>(null);

  const showStatus = (text: string) => {
    if (statusTimer) clearTimeout(statusTimer);
    setLocalStatus(text);
    const timer = setTimeout(() => setLocalStatus(''), 5000);
    setStatusTimer(timer);
  };

  useEffect(() => {
    return () => { if (statusTimer) clearTimeout(statusTimer); };
  }, [statusTimer]);

  useEffect(() => {
    setNumbers(asArray<string>(data?.latestNumbers));
    setHistoryRows(asArray<any>(data?.recentNumbers).slice(0, 100));
  }, [data?.latestNumbers, data?.recentNumbers]);

  const allocate = async () => {
    if (allocatingRef.current) return;
    try {
      if (!targetFormRef.current) throw new Error('取号选项尚未就绪，请稍后重试');
      // Browser-restored select values may not have dispatched React change events.
      const selectedTarget = readNumberTarget(
        new FormData(targetFormRef.current),
        asArray(data?.projects), asArray(data?.systems), asArray(data?.subsystems),
      );
      if (selectedTarget.projectId !== target.projectId || selectedTarget.systemId !== target.systemId
        || selectedTarget.subsystemId !== target.subsystemId) {
        logger.warn(JSON.stringify({ event: 'number_target_state_recovered',
          state: target, selected: selectedTarget }));
      }
      setTarget(selectedTarget);
      allocatingRef.current = true;
      setAllocating(true);
      const parsedCount = Math.min(99, Math.max(1, Number(count) || 1));
      setCount(String(parsedCount));
      const result = await modelSyncApi.allocateNumbers({
        ...selectedTarget,
        modelType,
        count: parsedCount,
        requestKey: `${Date.now()}_${Math.random().toString(16).slice(2)}`,
      });
      setNumbers(result.numbers || []);
      const numCount = result.numbers?.length || 0;
      showStatus(result.reused ? '重复请求已复用首次生成结果' : `已生成${numCount}个模型号`);
      await refresh();
    } catch (error) {
      showStatus(displayError(error));
      setMessage(displayError(error), true);
    } finally {
      allocatingRef.current = false;
      setAllocating(false);
    }
  };

  const loadHistory = async (nextFilters = historyFilters, nextLimit = historyLimit) => {
    setHistoryLoading(true);
    try {
      const rows = await modelSyncApi.numberHistory({ ...nextFilters, createdBy: data?.user?.displayName, limit: nextLimit });
      setHistoryRows(rows);
    } catch (error) {
      showStatus(displayError(error));
      setMessage(displayError(error), true);
    } finally {
      setHistoryLoading(false);
    }
  };

  const updateHistoryFilters = async (nextFilters: any) => {
    setHistoryFilters(nextFilters);
    setHistoryLimit(100);
    await loadHistory(nextFilters, 100);
  };

  const exportHistory = async () => {
    setHistoryLoading(true);
    setMessage('正在生成表格...');
    try {
      const rows = await modelSyncApi.numberHistory({ ...historyFilters, createdBy: data?.user?.displayName, limit: 5000 });
      if (!rows.length) throw new Error('当前筛选条件下没有可导出的模型号记录');
      downloadWorkbook(createNumberHistoryWorkbook(rows), `模型号生成记录_${exportStamp()}.xlsx`);
      setLocalStatus(`已导出 ${rows.length} 条记录`);
      setMessage(`已导出 ${rows.length} 条模型号生成记录`);
    } catch (error) {
      setMessage(displayError(error), true);
    } finally {
      setHistoryLoading(false);
    }
  };

  const loadMore = async () => {
    const nextLimit = historyLimit + 100;
    setHistoryLimit(nextLimit);
    await loadHistory(historyFilters, nextLimit);
  };

  return (
    <section className="ms-panel">
      <form ref={targetFormRef} className="ms-number-toolbar" onSubmit={(event) => { event.preventDefault(); void allocate(); }}>
        <TargetSelectors data={data} value={target} onChange={setTarget} />
        <label>模型类型
          <select value={modelType} onChange={(e) => setModelType(e.target.value as AllocateModelNumbersRequest['modelType'])}>
            {modelTypes.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}
          </select>
        </label>
        <label>数量（单次最大99个）
          <input
            type="number"
            min={1}
            max={99}
            value={count}
            onChange={(e) => {
              const next = e.target.value;
              if (next === '') {
                setCount('');
                return;
              }
              const numeric = Number(next);
              if (!Number.isFinite(numeric)) return;
              setCount(String(Math.min(99, Math.max(0, Math.trunc(numeric)))));
            }}
            onBlur={() => setCount(String(Math.min(99, Math.max(1, Number(count) || 1))))}
          />
        </label>
        <button type="submit" className="ms-primary ms-form-button" disabled={allocating}>{allocating ? '正在生成…' : '生成模型号'}</button>
      </form>
      <div className="ms-result">
        <div className="ms-result-head">
          <h3>最近一次生成结果</h3>
          {localStatus && <span className="ms-result-status">{localStatus}</span>}
          <button className="ms-icon-button" disabled={!numbers.length} onClick={async () => {
            try {
              await navigator.clipboard.writeText(numbers.join('\n'));
              showStatus(`已复制 ${numbers.length} 个模型号`);
            } catch {
              showStatus('复制失败，请检查浏览器剪贴板权限');
            }
          }}><Copy size={16} />复制</button>
        </div>
        <pre>{numbers.join('\n') || '尚未生成'}</pre>
      </div>
      <div className="ms-card ms-number-history">
        <h3>模型号生成记录</h3>
        <div className="ms-number-history-tools">
          <HistoryFilters data={data} value={historyFilters} onChange={updateHistoryFilters} />
          <span className="ms-history-buttons">
            <button className="ms-secondary ms-icon-button" disabled={historyLoading} onClick={exportHistory}>
              <Download size={16} />导出表格
            </button>
            <button className="ms-secondary ms-icon-button" disabled={historyLoading} onClick={loadMore}>加载更多（+100）</button>
          </span>
        </div>
        <NumberHistoryTable rows={historyRows} loading={historyLoading} />
      </div>
    </section>
  );
}

function UploadPanel({ data, refresh, setMessage }: any) {
  const [target, setTarget] = useState<any>({});
  const [changeNote, setChangeNote] = useState('');
  const [topModelName, setTopModelName] = useState('');
  const [files, setFiles] = useState<any[]>([]);
  const [precheck, setPrecheck] = useState<any>(null);
  const [agentPrompt, setAgentPrompt] = useState<any>(null);
  const [agentCheck, setAgentCheck] = useState<{ phase: 'checking' | 'idle' | 'waiting' | 'success' | 'failed'; message: string }>({
    phase: 'checking',
    message: '正在检测本机 Agent 状态...',
  });
  const [uploading, setUploading] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [precheckOpen, setPrecheckOpen] = useState(false);
  const [taskNotice, setTaskNotice] = useState<null | {
    kind: 'upload' | 'download';
    phase: 'running' | 'success' | 'failed';
    title: string;
    detail: string;
    estimate: string;
  }>(null);
  const [folderSelectionId, setFolderSelectionId] = useState('');
  const bindingAttemptRef = useRef(0);
  const [hashProgress, setHashProgress] = useState({ completed: 0, total: 0, current: '' });
  const [decisions, setDecisions] = useState({
    pendingBackup: false,
    targetMismatch: false,
    suspectedTypo: false,
    rename: false,
    standard: false,
    crossSubsystemMissing: false,
    crossBaselineConflict: false,
    ownerBaselineConflict: false,
  });

  const resetDecisions = () => setDecisions({
    pendingBackup: false,
    targetMismatch: false,
    suspectedTypo: false,
    rename: false,
    standard: false,
    crossSubsystemMissing: false,
    crossBaselineConflict: false,
    ownerBaselineConflict: false,
  });
  useEscapeClose(Boolean(taskNotice || precheckOpen), () => {
    if (taskNotice) setTaskNotice(null);
    else setPrecheckOpen(false);
  });

  const hasRequiredAgentCapabilities = (status: any) => Boolean(
    status?.supportsUploadRulesV2
      && status?.supportsOwnerBoundUploads
      && status?.supportsBrowserBridgeUploads
      && status?.supportsNativeFolderSelection
      && status?.supportsBrowserBridgeExport,
  );
  const isAgentReady = (status: any) => Boolean(status?.online && hasRequiredAgentCapabilities(status));
  const isAgentOutdated = (status: any) => Boolean(status?.localReachable && !hasRequiredAgentCapabilities(status));

  const loadCurrentAgentStatus = async () => {
    const cloudStatus = await modelSyncApi.agentStatus();
    try {
      const localStatus = await localAgentRequest('/status');
      const capabilities = asArray<string>(localStatus.capabilities);
      const ownerMatches = String(localStatus.ownerUserId || '') === String(cloudStatus.ownerKey || '');
      if (ownerMatches) {
        await modelSyncApi.localAgentHeartbeat({
          agentId: localStatus.agentId,
          ownerUserId: localStatus.ownerUserId,
          ownerName: localStatus.ownerName,
          version: localStatus.version,
          capabilities,
        });
      }
      return {
        ...cloudStatus,
        deployed: true,
        online: ownerMatches,
        localReachable: true,
        ownerMatches,
        capabilities,
        supportsUploadRulesV2: capabilities.includes('upload_rules_v2'),
        supportsOwnerBoundUploads: capabilities.includes('owner_bound_upload_v1'),
        supportsBrowserBridgeUploads: capabilities.includes('browser_bridge_upload_v1'),
        supportsNativeFolderSelection: capabilities.includes('native_folder_selection_v1'),
        supportsBrowserBridgeExport: capabilities.includes('browser_bridge_export_v1'),
        agent: {
          agentId: localStatus.agentId,
          ownerUserId: localStatus.ownerUserId,
          ownerName: localStatus.ownerName,
          version: localStatus.version,
        },
      };
    } catch {
      return {
        ...cloudStatus,
        online: false,
        localReachable: false,
        supportsBrowserBridgeUploads: false,
        supportsBrowserBridgeExport: false,
      };
    }
  };

  const syncAgentStatus = (status: any) => {
    setAgentPrompt(status);
    if (isAgentReady(status)) {
      setAgentCheck({
        phase: 'success',
        message: `本机 Agent 已部署、绑定并在线${status?.agent?.ownerName ? `（${status.agent.ownerName}）` : ''}。`,
      });
      return;
    }
    setAgentCheck({
      phase: 'idle',
      message: status?.deployed
        ? '已找到当前用户绑定的 Agent，但 Agent 当前离线。'
        : '尚未检测到当前用户已绑定的本机 Agent。',
    });
  };

  useEffect(() => {
    let active = true;
    loadCurrentAgentStatus()
      .then((status) => {
        if (active) syncAgentStatus(status);
      })
      .catch((error) => {
        if (active) setAgentCheck({ phase: 'failed', message: `Agent 状态检测失败：${displayError(error)}` });
      });
    return () => {
      active = false;
      bindingAttemptRef.current += 1;
    };
  }, []);

  const chooseFolder = async () => {
    try {
      setUploading(true);
      if (!(await ensureLocalAgentReady())) return;
      const result = await localAgentRequest('/select-upload-folder', {
        method: 'POST',
        body: JSON.stringify({ ownerUserId: agentPrompt?.ownerKey }),
      });
      if (result.cancelled) return;
      const selectedFiles = asArray<any>(result.files);
      setFolderSelectionId(String(result.selectionId || ''));
      setFiles(selectedFiles);
      setPrecheck(null);
      resetDecisions();
      setMessage(`已选择完整模型文件夹“${result.folderName || ''}”，包含 ${selectedFiles.length} 个文件`);
    } catch (error) {
      setFolderSelectionId('');
      setFiles([]);
      setPrecheck(null);
      setMessage(`文件夹选择失败：${displayError(error)}`, true);
    } finally {
      setUploading(false);
    }
  };

  const waitForAgentBinding = async (attempt: number) => {
    const deadline = Date.now() + 60_000;
    let lastError = '';
    while (bindingAttemptRef.current === attempt && Date.now() < deadline) {
      await new Promise((resolve) => window.setTimeout(resolve, 1500));
      try {
        const status = await loadCurrentAgentStatus();
        setAgentPrompt(status);
        if (isAgentReady(status)) {
          const text = `本机 Agent 已成功绑定并在线${status?.agent?.ownerName ? `（${status.agent.ownerName}）` : ''}，可以重新提交上传。`;
          setAgentCheck({ phase: 'success', message: text });
          setMessage(text, true);
          refresh().catch(() => undefined);
          return;
        }
      } catch (error) {
        lastError = displayError(error);
      }
    }
    if (bindingAttemptRef.current !== attempt) return;
    const text = lastError
      ? `本机 Agent 绑定检测失败：${lastError}`
      : '60 秒内未收到当前用户本机 Agent 的绑定心跳。请确认浏览器已允许打开 ENSModelSyncAgent；如仍失败，请下载并重新部署最新版 Agent。';
    setAgentCheck({ phase: 'failed', message: text });
    setMessage(text, true);
  };

  const requestAgentBinding = (status: any) => {
    const url = status?.bindUrl || status?.wakeUrl;
    if (!url) {
      const text = '未获取到本机 Agent 绑定地址，请下载并部署最新版 Agent。';
      setAgentCheck({ phase: 'failed', message: text });
      setMessage(text, true);
      return false;
    }
    const attempt = bindingAttemptRef.current + 1;
    bindingAttemptRef.current = attempt;
    window.location.href = url;
    const text = '已请求绑定/唤醒本机 Agent。若浏览器询问是否打开 ENSModelSyncAgent，请选择允许；系统正在等待 Agent 回传结果。';
    setAgentCheck({ phase: 'waiting', message: text });
    setMessage(text, true);
    void waitForAgentBinding(attempt);
    return true;
  };

  const wakeAgent = () => {
    requestAgentBinding(agentPrompt);
  };

  const downloadAgent = () => {
    if (agentPrompt?.downloadUrl) {
      const rawUrl = String(agentPrompt.downloadUrl);
      const appBase = window.location.pathname.match(/^\/app\/[^/]+/)?.[0] || '';
      const resolvedUrl = rawUrl.startsWith('/api/') && appBase ? `${appBase}${rawUrl}` : rawUrl;
      window.open(resolvedUrl, '_blank');
      return;
    }
    setMessage('暂未配置 Agent 下载链接，请联系管理员在系统运维中配置 agent_download_url。', true);
  };

  const resolveAppUrl = (rawUrl: string) => {
    const appBase = window.location.pathname.match(/^\/app\/[^/]+/)?.[0] || '';
    return rawUrl.startsWith('/api/') && appBase ? `${appBase}${rawUrl}` : rawUrl;
  };

  const agentDownloadMessage = (prefix: string, url: string) => (
    <span>
      {prefix}
      <a href={url} target="_blank" rel="noreferrer">下载最新版 Agent</a>
    </span>
  );

  const estimatedUploadTime = () => {
    const totalBytes = files.reduce((sum, item) => sum + Number(item.fileSize || 0), 0);
    const seconds = Math.max(30, Math.ceil(15 + files.length * 0.4 + totalBytes / (20 * 1024 * 1024)));
    return seconds < 60 ? '预计约 1 分钟完成' : `预计约 ${Math.ceil(seconds / 60)} 分钟完成`;
  };

  const modelDownload = async () => {
    if (!target.projectId || !target.systemId || !target.subsystemId) {
      setMessage('请先选择需要下载的项目、系统和子系统', true);
      return;
    }
    setDownloading(true);
    let jobUid = '';
    let targetSelected = false;
    try {
      const status = await loadCurrentAgentStatus();
      setAgentPrompt(status);
      syncAgentStatus(status);
      if (!isAgentReady(status)) {
        if (isAgentOutdated(status)) {
          const downloadUrl = resolveAppUrl(status.downloadUrl || '');
          setMessage(agentDownloadMessage('当前本机 Agent 版本过旧，上传和下载能力不完整，请重新部署：', downloadUrl), true);
          return;
        }
        if (status.deployed && status.localReachable) {
          setMessage('本机 Agent 尚未与当前飞书用户完成绑定，请先点击“绑定/唤醒本机 Agent”。', true);
          return;
        }
        if (status.downloadUrl) {
          setMessage(agentDownloadMessage('未检测到可通信的本机 Agent。请先下载并部署 Agent：', resolveAppUrl(status.downloadUrl)), true);
        } else {
          setMessage('未检测到可通信的本机 Agent，请先下载并部署最新版 Agent。', true);
        }
        return;
      }
      const result = await modelSyncApi.exportModelFolder(target);
      jobUid = String(result.jobUid || '');
      setMessage('正在调用本机 Agent，请在弹出的窗口中选择模型下载位置。');
      const selection = await localAgentRequest('/select-export-target', {
        method: 'POST',
        body: JSON.stringify({ ownerUserId: status.ownerKey }),
      });
      if (selection.cancelled || !selection.targetPath) {
        await modelSyncApi.setLocalModelFolderExportTarget(jobUid, { targetPath: '' });
        setMessage('已取消模型下载位置选择。');
        return;
      }
      targetSelected = true;
      await modelSyncApi.setLocalModelFolderExportTarget(jobUid, { targetPath: selection.targetPath });
      setTaskNotice({
        kind: 'download',
        phase: 'running',
        title: 'Agent 已接到模型下载任务',
        detail: 'Agent 正在后台复制该子系统的 Model 文件夹。可以关闭此窗口，任务会继续静默执行。',
        estimate: '预计 1 至 5 分钟完成，实际时间取决于文件数量和共享盘速度',
      });
      const localResult = await localAgentRequest('/export-model-folder', {
        method: 'POST',
        body: JSON.stringify({
          ownerUserId: status.ownerKey,
          sourcePath: result.sourcePath,
          targetPath: selection.targetPath,
        }),
      });
      const completion = localResult.completion || {};
      await modelSyncApi.completeLocalModelFolderExport(jobUid, completion);
      setTaskNotice((current) => current ? {
        ...current,
        phase: 'success',
        title: '模型下载完成',
        detail: `已复制 ${completion.copiedFiles || 0} 个文件至 ${completion.destinationPath || selection.targetPath}。`,
        estimate: '',
      } : null);
      setMessage(`模型下载完成，共复制 ${completion.copiedFiles || 0} 个文件。`);
    } catch (error) {
      const errorMessage = displayError(error);
      if (jobUid && targetSelected) {
        await modelSyncApi.completeLocalModelFolderExport(jobUid, {
          status: 'failed',
          totalFiles: 0,
          copiedFiles: 0,
          errorMessage,
        }).catch(() => undefined);
      }
      setTaskNotice((current) => current ? {
        ...current,
        phase: 'failed',
        title: '模型下载失败',
        detail: errorMessage,
        estimate: '',
      } : null);
      setMessage(`模型下载失败：${errorMessage}`, true);
    } finally {
      setDownloading(false);
    }
  };

  const ensureLocalAgentReady = async () => {
    const status = await loadCurrentAgentStatus();
    if (isAgentReady(status)) {
      syncAgentStatus(status);
      return true;
    }
    setAgentPrompt(status);
    setPrecheckOpen(false);
    if (isAgentOutdated(status)) {
      setMessage('上传失败：当前本机 Agent 版本过旧，上传和下载能力不完整。请下载并重新部署最新版 Agent 后再提交。', true);
      return false;
    }
    requestAgentBinding(status);
    return false;
  };

  const payload = { ...target, files, changeNote, topModelName, sourceScope: 'local' };

  const hashSelectedFiles = async () => {
    if (!folderSelectionId) throw new Error('本机文件夹选择会话不存在，请重新选择完整模型文件夹');
    const nextFiles = files.map((file) => ({ ...file }));
    setHashProgress({ completed: 0, total: nextFiles.length, current: '' });
    setHashProgress((prev) => ({ ...prev, current: '本机 Agent 正在校验文件...' }));
    const result = await localAgentRequest('/hash-selection', {
      method: 'POST',
      body: JSON.stringify({
        selectionId: folderSelectionId,
        relativePaths: nextFiles.map((file) => file.relativePath),
      }),
    });
    const hashByPath = new Map(
      asArray<any>(result.hashes).map((item) => [String(item.relativePath), String(item.localHash || '')]),
    );
    for (const item of nextFiles) {
      item.localHash = hashByPath.get(String(item.relativePath)) || '';
      if (!item.localHash) throw new Error(`本机 Agent 未返回文件哈希：${item.relativePath || item.fileName}`);
    }
    setHashProgress({ completed: nextFiles.length, total: nextFiles.length, current: '' });
    setFiles(nextFiles);
    return nextFiles;
  };

  const modelUpload = async () => {
    if (!target.projectId || !target.systemId) { setMessage('请先选择项目和系统', true); return; }
    const payload = { ...target, files, changeNote, topModelName, sourceScope: 'local' };
    try {
      setUploading(true);
      setPrecheck(null);
      resetDecisions();
      setPrecheckOpen(true);
      const hashedFiles = await hashSelectedFiles();
      const result = await modelSyncApi.precheckUpload({ ...payload, files: hashedFiles });
      setPrecheck(result);
      setMessage(!result.canSubmit
        ? '预检存在硬阻断项，本次上传不能继续'
        : result.requiresConfirmation ? '基础预检通过，请逐项确认风险清单' : '预检通过，可以提交上传任务',
        !result.canSubmit,
      );
    } catch (error) {
      setMessage(displayError(error), true);
    } finally {
      setUploading(false);
    }
  };

  const submit = async () => {
    try {
      setSubmitting(true);
      if (!(await ensureLocalAgentReady())) {
        setPrecheckOpen(false);
        return;
      }
      const confirmedStandardKeys = decisions.standard ? asArray<any>(precheck?.standards).map((item) => item.modelKey) : [];
      const confirmedRenameKeys = decisions.rename ? asArray<any>(precheck?.renameWarnings).map((item) => item.modelKey) : [];
      const confirmedCrossSubsystemMissingKeys = decisions.crossSubsystemMissing
        ? asArray<any>(precheck?.crossSubsystemMissing).map((item) => item.modelKey) : [];
      const useBaselineKeys = decisions.crossBaselineConflict
        ? asArray<any>(precheck?.crossBaselineConflicts).map((item) => item.modelKey) : [];
      const confirmedOwnerBaselineKeys = decisions.ownerBaselineConflict
        ? asArray<any>(precheck?.provisionalConflicts).map((item) => item.modelKey) : [];
      const result = await modelSyncApi.submitUpload({
        ...payload,
        confirmedStandardKeys,
        confirmedRenameKeys,
        forceUiTarget: decisions.targetMismatch,
        suspectedTypoAction: decisions.suspectedTypo ? 'accept_as_standard' : 'abort',
        cancelPendingBackups: decisions.pendingBackup,
        redundantAction: 'keep',
        confirmedCrossSubsystemMissingKeys,
        useBaselineKeys,
        confirmedOwnerBaselineKeys,
      });
      setPrecheckOpen(false);
      setTaskNotice({
        kind: 'upload',
        phase: 'running',
        title: 'Agent 已接到模型上传任务',
        detail: 'Agent 正在后台写入企业共享盘。可以关闭此窗口，任务会继续静默执行。',
        estimate: estimatedUploadTime(),
      });
      let completion: any;
      try {
        const localResult = await localAgentRequest('/upload-task', {
          method: 'POST',
          body: JSON.stringify({
            ownerUserId: result.ownerUserId,
            task: result.localTask,
          }),
        });
        completion = localResult.completion;
      } catch (error) {
        completion = {
          agentId: result.ownerUserId,
          status: 'failed',
          successFiles: 0,
          skippedFiles: 0,
          failedFiles: asArray<any>(result.localTask?.files).length,
          files: [],
          errorMessage: displayError(error),
        };
      }
      await modelSyncApi.completeLocalUpload(result.batchUid, completion);
      if (completion.status === 'success') {
        setTaskNotice((current) => current ? {
          ...current,
          phase: 'success',
          title: '模型上传完成',
          detail: `共写入 ${completion.successFiles} 个文件。`,
          estimate: '',
        } : null);
        setMessage(`上传完成：${result.batchUid}，共写入 ${completion.successFiles} 个文件`, true);
      } else {
        setTaskNotice((current) => current ? {
          ...current,
          phase: 'failed',
          title: '模型上传失败',
          detail: completion.errorMessage || `${completion.failedFiles || 0} 个文件处理失败`,
          estimate: '',
        } : null);
        setMessage(`上传失败：${completion.errorMessage || `${completion.failedFiles || 0} 个文件处理失败`}`, true);
      }
      setPrecheck(null);
      setPrecheckOpen(false);
      await refresh();
    } catch (error) {
      setMessage(displayError(error), true);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <section className="ms-panel">
      <TargetSelectors data={data} value={target} onChange={setTarget} uploadUserId={data?.user?.id} />
      {!asArray<any>(data?.subsystemUploaders).some((item) => item.userId === data?.user?.id) && (
        <div className="ms-precheck-section blocking">当前账号尚未被配置为任何二级子系统负责人，无法提交模型上传。请联系项目管理员在“项目配置 → 子系统配置”中指定负责人。</div>
      )}
      <div>
        <div style={{ marginBottom: '8px', fontSize: '14px', color: 'var(--ms-text-primary)' }}>请选择待上传的完整模型文件夹，所有上传任务均由当前用户所在电脑的本机 Agent 执行</div>
        <div className="ms-upload-source-row ms-upload-source-single">
          <button type="button"
            className={files.length > 0 ? 'ms-folder-picked' : ''}
            onClick={chooseFolder}><FolderTree size={16} />选择完整模型文件夹</button>
        </div>
      </div>
      <div className="ms-file-info-box">
        <span className="ms-file-count">已选择 {files.length} 个文件。浏览器仅读取文件名、类型和哈希用于预检，模型文件由当前用户绑定的本机 Agent 写入企业共享盘。</span>
      </div>
      {(agentPrompt || agentCheck.phase === 'checking' || agentCheck.phase === 'failed') && (
        <div className={`ms-agent-prompt ms-agent-prompt-${agentCheck.phase}`}>
          <b>{agentCheck.phase === 'waiting'
            ? '正在绑定/唤醒本机 Agent'
            : agentCheck.phase === 'success'
              ? '本机 Agent 已就绪'
              : agentCheck.phase === 'failed'
                ? '本机 Agent 检测失败'
                : isAgentOutdated(agentPrompt)
                  ? '本机 Agent 版本过旧'
                  : agentPrompt?.deployed ? '本机 Agent 当前不在线' : '未检测到本机 Agent'}</b>
          <span>
            {agentCheck.phase === 'checking' || agentCheck.phase === 'waiting' || agentCheck.phase === 'success' || agentCheck.phase === 'failed'
              ? agentCheck.message
              : isAgentOutdated(agentPrompt)
                ? '当前 Agent 的上传或下载能力不完整，不能执行新版模型传输任务。请下载并重新部署最新版 Agent。'
                : agentPrompt?.deployed
                  ? '所有模型上传均由你的办公电脑 Agent 执行。请先唤醒本机 Agent，待状态恢复在线后再提交。'
                  : '所有模型上传均需先在你的办公电脑部署并绑定 Agent。部署完成后回到本页面点击绑定/唤醒，系统会在此处显示最终结果。'}
          </span>
          <div>
            {agentCheck.phase !== 'waiting' && !isAgentReady(agentPrompt) && !isAgentOutdated(agentPrompt) && (
              <button className="ms-primary" onClick={wakeAgent}>绑定/唤醒本机 Agent</button>
            )}
            {(!agentPrompt?.deployed || isAgentOutdated(agentPrompt) || agentCheck.phase === 'failed') && <button className="ms-secondary" onClick={downloadAgent}>下载最新版 Agent</button>}
          </div>
        </div>
      )}
      <label>版本描述
        <textarea value={changeNote} maxLength={500} onChange={(e) => setChangeNote(e.target.value)} placeholder="描述本次模型变更，必填，最多 500 字" />
      </label>
      <label>顶层模型（选填）
        <select value={topModelName} onChange={(e) => setTopModelName(e.target.value)}>
          <option value="">请选择顶层模型</option>
          {files
            .filter((file) => MODEL_NUMBER_RE.test(file.fileName))
            .map((file) => <option key={file.relativePath || file.fileName} value={file.fileName}>{file.fileName}</option>)}
        </select>
      </label>
      <div className="ms-actions ms-upload-actions">
        <button className="ms-primary" disabled={uploading || !files.length} onClick={modelUpload}><Upload size={16} />模型上传</button>
        <button className="ms-secondary" disabled={downloading} onClick={modelDownload}><Download size={16} />模型下载</button>
      </div>
      {precheckOpen && (
        <div className="ms-precheck-dialog" role="dialog" aria-modal="true">
          <div className="ms-precheck-card">
            <div className="ms-result-head">
              <h3>上传预检</h3>
              <button className="ms-row-action" onClick={() => setPrecheckOpen(false)}>关闭</button>
            </div>
            <PrecheckResult precheck={precheck} files={files} decisions={decisions} setDecisions={setDecisions} topModelName={topModelName} loading={uploading} hashProgress={hashProgress} />
            <div className="ms-actions">
              <button className="ms-secondary" style={{ minWidth: '110px', whiteSpace: 'nowrap' }} onClick={() => setPrecheckOpen(false)}>取消</button>
              <button className="ms-primary" style={{ minWidth: '140px', whiteSpace: 'nowrap' }} disabled={!precheckReady(precheck, decisions) || submitting} onClick={submit}>确认并提交上传</button>
            </div>
          </div>
        </div>
      )}
      {taskNotice && (
        <div className="ms-precheck-dialog" role="dialog" aria-modal="true">
          <div className="ms-task-notice-card">
            <div className={`ms-task-notice-icon ${taskNotice.phase}`}>
              {taskNotice.phase === 'running' ? <RefreshCw className="ms-spin" size={34} /> : taskNotice.phase === 'success' ? <Download size={34} /> : <X size={34} />}
            </div>
            <h3>{taskNotice.title}</h3>
            <p>{taskNotice.detail}</p>
            {taskNotice.estimate && <span>{taskNotice.estimate}</span>}
            <button className="ms-secondary" onClick={() => setTaskNotice(null)}>
              {taskNotice.phase === 'running' ? '关闭并在后台执行' : '关闭'}
            </button>
          </div>
        </div>
      )}
      <LatestUploadTable rows={asArray<any>(data?.latestUploadRecords)} />
    </section>
  );
}

function precheckReady(precheck: any, decisions: any) {
  if (!precheck?.canSubmit) return false;
  const required = precheck.confirmations || {};
  return (!required.targetMismatch || decisions.targetMismatch)
    && (!required.suspectedTypo || decisions.suspectedTypo)
    && (!required.rename || decisions.rename)
    && (!required.standard || decisions.standard)
    && (!required.pendingBackup || decisions.pendingBackup)
    && (!required.crossSubsystemMissing || decisions.crossSubsystemMissing)
    && (!required.crossBaselineConflict || decisions.crossBaselineConflict)
    && (!required.ownerBaselineConflict || decisions.ownerBaselineConflict);
}

function PrecheckResult({ precheck, files, decisions, setDecisions, topModelName, loading, hashProgress }: any) {
  if (!precheck) return (
    <div className="ms-empty ms-precheck-loading">
      <RefreshCw size={18} className={loading ? 'ms-spin' : ''} />
      <span>{loading
        ? `模型正在本地校验，请稍后。已完成 ${hashProgress?.completed || 0}/${hashProgress?.total || files.length}${hashProgress?.current ? `，正在校验 ${hashProgress.current}` : ''}。仅在浏览器读取文件并计算哈希，不上传源文件。`
        : `已选择 ${files.length} 个文件。先执行预检，再提交 Agent。`}</span>
    </div>
  );
  const hardBlocks = [
    ['文件类型不允许', precheck.invalidExtensions, '文件后缀不在当前项目允许清单内。请在项目配置中添加对应后缀，或排除这些文件后重新选择文件夹。'],
    ['未生成模型号', precheck.unallocated, '识别为模型号，但未在模型号生成记录中分配。请先在"模型号生成"页面为这些模型分配编号后再上传。'],
    ['文件哈希未完成', precheck.missingHashes, '文件未完成本地 SHA-256 校验，请重新执行预检。'],
  ];
  const confirmationSections = [
    ['crossSubsystemMissing', '跨子系统首次上传', precheck.crossSubsystemMissing, '这些模型属于其他二级子系统，所属子系统尚无正式基线。确认后允许将本地文件上传到当前目标，并记录为跨系统临时实例。'],
    ['crossBaselineConflict', '跨子系统模型与基线不一致', precheck.crossBaselineConflicts, '所属子系统已有正式基线，且本地文件内容不同。勾选后将忽略本地文件，由 Agent 使用所属子系统现有基线；如需保留本地修改，请取消上传并申请新模型号。'],
    ['ownerBaselineConflict', '首次建立正式基线时发现外部实例不一致', precheck.provisionalConflicts, '这些模型此前已在其他子系统形成临时实例，且与当前文件不一致。只有当前所属子系统负责人可以确认以本地文件建立正式基线；现有外部实例不会静默覆盖，后续需按正式基线更新。'],
    ['suspectedTypo', '疑似模型号输入错误', precheck.suspectedTypos, '文件名疑似拼写错误，可能为模型号输入有误。请核对原始文件命名，确认无误后方可继续。'],
    ['rename', '模型命名变化', precheck.renameWarnings, '模型号未变化但文件名改变。确认后将按新文件名升版，如非本意请修正文件名后重新预检。'],
    ['standard', '标准件确认', precheck.standards, '以下文件未识别为模型号，将按标准件处理。如实际为模型号请检查命名格式后重新预检。'],
  ];
  const itemText = (row: any) => row.fileName || row.currentFileName || row.modelKey || JSON.stringify(row);
  return (
    <div className="ms-precheck">
      <div className="ms-precheck-summary">
        <b className={precheck.canSubmit ? 'ok' : 'bad'}>{precheck.canSubmit ? '基础预检通过' : '预检存在硬阻断'}</b>
        <span>共 {precheck.summary?.totalFiles || files.length} 个文件</span>
        <span>模型号 {precheck.summary?.managedFiles || 0} 个</span>
        <span>标准件 {precheck.summary?.standardFiles || 0} 个</span>
      </div>
      {precheck.backups?.running > 0 && (
        <div className="ms-precheck-section blocking">
          <h4>上一版本正在备份</h4>
          <p>检测到 {precheck.backups.running} 个运行中的备份任务，请等待备份完成后重新预检。</p>
        </div>
      )}
      {precheck.topModelInvalid && topModelName?.trim() && (
        <div className="ms-precheck-section blocking">
          <h4>顶层模型不在上传清单中</h4>
          <p>如填写顶层模型，必须选择本次文件夹内且后缀合法的文件。</p>
        </div>
      )}
      {hardBlocks.map(([title, rows, description]: any) => rows?.length ? (
        <div className="ms-precheck-section blocking" key={title}>
          <h4>{title}（{rows.length}）</h4>
          <p>{description}</p>
          <ul>{rows.map((row: any, idx: number) => <li key={idx}>{itemText(row)}</li>)}</ul>
        </div>
      ) : null)}
      {precheck.backups?.pending > 0 && (
        <div className="ms-precheck-section confirm">
          <h4>存在待处理备份任务（{precheck.backups.pending}）</h4>
          <p>继续提交会取消尚未开始的旧备份任务，并由本次上传重新建立覆盖前备份和完成后快照。</p>
          <label className="ms-precheck-confirm">
            <input type="checkbox" checked={Boolean(decisions.pendingBackup)} onChange={(event) => setDecisions({ ...decisions, pendingBackup: event.target.checked })} />
            <span>确认取消旧的待处理备份并继续</span>
          </label>
        </div>
      )}
      {confirmationSections.map(([key, title, rows, description]: any) => rows?.length ? (
        <div className="ms-precheck-section confirm" key={key}>
          <h4>{title}（{rows.length}）</h4>
          <p>{description}</p>
          <ul>{rows.map((row: any, idx: number) => (
            <li key={idx}>
              {itemText(row)}
              {row.previousFileName ? `：${row.previousFileName} → ${row.currentFileName}` : ''}
              {row.reason ? `（${row.reason}）` : ''}
            </li>
          ))}</ul>
          <label className="ms-precheck-confirm">
            <input type="checkbox" checked={Boolean(decisions[key])} onChange={(event) => setDecisions({ ...decisions, [key]: event.target.checked })} />
            <span>{key === 'crossBaselineConflict'
              ? '使用所属子系统现有基线版本，本地冲突文件不上传'
              : key === 'ownerBaselineConflict'
                ? '确认以当前本地文件建立所属子系统正式基线'
                : '我已检查并确认继续'}</span>
          </label>
        </div>
      ) : null)}
      {precheck.crossBaselineSame?.length > 0 && (
        <div className="ms-precheck-section info">
          <h4>已匹配跨子系统基线（{precheck.crossBaselineSame.length}）</h4>
          <p>本地文件与所属子系统正式基线一致。提交后不采用本地文件，由 Agent 从基线复制到当前目标子系统。</p>
          <ul>{precheck.crossBaselineSame.map((row: any) => <li key={row.modelKey}>{row.modelKey}：{row.baselineFileName}</li>)}</ul>
        </div>
      )}
      {precheck.provisionalMatches?.length > 0 && (
        <div className="ms-precheck-section info">
          <h4>外部临时实例与当前文件一致（{precheck.provisionalMatches.length}）</h4>
          <p>当前上传将为所属子系统建立正式基线，已有跨子系统临时实例内容一致，无需额外处理。</p>
        </div>
      )}
      {precheck.canSubmit && !precheck.requiresConfirmation && <div className="ms-precheck-ready">未发现阻断或需确认项，可以提交上传。</div>}
      {precheck.details?.length > 0 && (
        <div className="ms-file-list-box" style={{ maxHeight: '260px', overflowY: 'auto', border: '1px solid var(--ms-border)', borderRadius: '6px' }}>
          <table className="ms-table" style={{ margin: 0 }}>
            <thead>
              <tr>
                <th style={{ width: '48px', position: 'sticky', top: 0, background: '#fff' }}>序号</th>
                <th style={{ position: 'sticky', top: 0, background: '#fff' }}>模型号/标准件</th>
                <th style={{ width: '80px', position: 'sticky', top: 0, background: '#fff' }}>类型</th>
                <th style={{ position: 'sticky', top: 0, background: '#fff' }}>文件名</th>
              </tr>
            </thead>
            <tbody>
              {precheck.details.slice(0, 10).map((d: any, idx: number) => (
                <tr key={d.fileName || idx}>
                  <td>{idx + 1}</td>
                  <td>{d.fileKind === 'standard' ? '标准件' : d.modelKey || '-'}</td>
                  <td>{d.fileKind === 'standard' ? '标准件' : '模型号'}</td>
                  <td>{d.fileName || '-'}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {precheck.details.length > 10 && (
            <div style={{ padding: '6px 12px', fontSize: '12px', color: 'var(--ms-text-secondary)', textAlign: 'center', borderTop: '1px solid var(--ms-border)' }}>
              ……共 {precheck.details.length} 个文件，仅显示前 10 个
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function TableMoreButton({ onClick }: { onClick: () => void }) {
  return <div className="ms-table-more"><button className="ms-secondary" onClick={onClick}>加载更多（+100）</button></div>;
}

function LatestUploadTable({ rows }: { rows: any[] }) {
  const [visibleLimit, setVisibleLimit] = useState(100);
  useEffect(() => setVisibleLimit(100), [rows]);
  const visibleRows = rows.slice(0, visibleLimit);
  return (
    <div className="ms-card ms-latest-upload">
      <h3>最近一次上传记录</h3>
      <div className="ms-table-wrap ms-table-rows-20">
        <table className="ms-table">
            <thead>
              <tr>
                <th>序号</th>
                <th>模型号/标准件</th>
                <th>版本号</th>
                <th>类型</th>
                <th>项目</th>
                <th>系统</th>
                <th>子系统</th>
                <th>文件名</th>
                <th>状态</th>
                <th>时间</th>
                <th>上传人</th>
              </tr>
            </thead>
            <tbody>
              {!rows.length ? <tr><td colSpan={11} className="ms-table-empty">暂无上传记录</td></tr> : visibleRows.map((row, idx) => (
                <tr key={`${row.modelKey || row.fileName || idx}-${idx}`}>
                  <td>{idx + 1}</td>
                  <td>{row.modelKey || '-'}</td>
                  <td>{formatModelVersion(row.version)}</td>
                  <td>{row.type || '-'}</td>
                  <td>{row.project || '-'}</td>
                  <td>{row.system || '-'}</td>
                  <td>{row.subsystem || '-'}</td>
                  <td>{row.fileName || '-'}</td>
                  <td>{row.status || '-'}</td>
                  <td>{formatTime(row.uploadedAt)}</td>
                  <td>{row.uploadedBy || '-'}</td>
                </tr>
              ))}
            </tbody>
        </table>
      </div>
      {rows.length > visibleLimit && <TableMoreButton onClick={() => setVisibleLimit((value) => value + 100)} />}
    </div>
  );
}

function UploadHistoryTable({
  rows,
  loading,
  compact = false,
  onViewDetails,
}: {
  rows: any[];
  loading?: boolean;
  compact?: boolean;
  onViewDetails?: (row: any) => void;
}) {
  return (
    <div className={`ms-table-wrap ${compact ? 'ms-table-rows-10' : 'ms-table-rows-20'}`}>
      <table className="ms-table">
            <thead>
              <tr>
                <th>上传时间</th>
                <th>项目</th>
                <th>系统</th>
                <th>子系统</th>
                <th>顶层模型</th>
                <th>上传人</th>
                <th>状态</th>
                <th>版本描述</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {!rows.length ? <tr><td colSpan={9} className="ms-table-empty">{loading ? '正在加载上传记录...' : '暂无上传记录'}</td></tr> : rows.map((row, idx) => (
                <tr key={row.batchUid || idx}>
                  <td>{formatTime(row.uploadedAt)}</td>
                  <td>{row.project || '-'}</td>
                  <td>{row.system || '-'}</td>
                  <td>{row.subsystem || '-'}</td>
                  <td>{row.topModelName || '-'}</td>
                  <td>{row.uploadedBy || '-'}</td>
                  <td><span className={`ms-upload-status ${uploadStatusClass(row.status)}`}>{uploadStatusLabel(row.status)}</span></td>
                  <td>{row.changeNote || '-'}</td>
                  <td>
                    <button className="ms-row-action ms-icon-button" onClick={() => onViewDetails?.(row)}>
                      <Search size={15} />查看详情
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
      </table>
    </div>
  );
}

function RecordsPanel({ data, setMessage }: any) {
  const isAdmin = data?.user?.role === 'Admin' || data?.user?.role === 'Superadmin';
  const [historyFilters, setHistoryFilters] = useState<any>({});
  const [historyLimit, setHistoryLimit] = useState(100);
  const [historyRows, setHistoryRows] = useState<any[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [uploadFilters, setUploadFilters] = useState<any>({});
  const [uploadLimit, setUploadLimit] = useState(100);
  const [uploadRows, setUploadRows] = useState<any[]>([]);
  const [uploadLoading, setUploadLoading] = useState(false);
  const [localStatus, setLocalStatus] = useState('');
  const [latestUploadsActive, setLatestUploadsActive] = useState(false);
  const [detailBatch, setDetailBatch] = useState<any>(null);
  const [detailRows, setDetailRows] = useState<any[]>([]);
  const [detailLoading, setDetailLoading] = useState(false);
  useEscapeClose(Boolean(detailBatch), () => setDetailBatch(null));

  useEffect(() => {
    let active = true;
    setHistoryLoading(true);
    setUploadLoading(true);
    const numberParams: any = { limit: 100 };
    if (!isAdmin) numberParams.createdBy = data?.user?.displayName;
    Promise.all([
      modelSyncApi.numberHistory(numberParams),
      modelSyncApi.uploadHistory({ limit: 100 }),
    ]).then(([numbers, uploads]) => {
      if (!active) return;
      setHistoryRows(numbers);
      setUploadRows(uploads);
    }).catch((error) => {
      if (!active) return;
      setLocalStatus(displayError(error));
      setMessage(displayError(error), true);
    }).finally(() => {
      if (!active) return;
      setHistoryLoading(false);
      setUploadLoading(false);
    });
    return () => { active = false; };
  }, [data?.user?.id, data?.user?.role, isAdmin]);

  const loadHistory = async (nextFilters = historyFilters, nextLimit = historyLimit) => {
    setHistoryLoading(true);
    try {
      const rows = await modelSyncApi.numberHistory({ ...nextFilters, limit: nextLimit });
      setHistoryRows(rows);
    } catch (error) {
      setLocalStatus(displayError(error));
      setMessage(displayError(error), true);
    } finally {
      setHistoryLoading(false);
    }
  };

  const updateHistoryFilters = async (nextFilters: any) => {
    setHistoryFilters(nextFilters);
    setHistoryLimit(100);
    await loadHistory(nextFilters, 100);
  };

  const exportHistory = async () => {
    setHistoryLoading(true);
    setMessage('正在生成表格...');
    try {
      const rows = await modelSyncApi.numberHistory({ ...historyFilters, limit: 5000 });
      if (!rows.length) throw new Error('当前筛选条件下没有可导出的模型号记录');
      downloadWorkbook(createNumberHistoryWorkbook(rows), `模型号生成记录_${exportStamp()}.xlsx`);
      setLocalStatus(`已导出 ${rows.length} 条记录`);
      setMessage(`已导出 ${rows.length} 条模型号生成记录`);
    } catch (error) {
      setMessage(displayError(error), true);
    } finally {
      setHistoryLoading(false);
    }
  };

  const loadMore = async () => {
    const nextLimit = historyLimit + 100;
    setHistoryLimit(nextLimit);
    await loadHistory(historyFilters, nextLimit);
  };

  const loadUploads = async (nextFilters = uploadFilters, nextLimit = uploadLimit) => {
    setUploadLoading(true);
    try {
      const rows = await modelSyncApi.uploadHistory({ ...nextFilters, limit: nextLimit, latest: latestUploadsActive ? 1 : undefined });
      setUploadRows(rows);
    } catch (error) {
      setLocalStatus(displayError(error));
      setMessage(displayError(error), true);
    } finally {
      setUploadLoading(false);
    }
  };

  const updateUploadFilters = async (nextFilters: any) => {
    setUploadFilters(nextFilters);
    setUploadLimit(100);
    setUploadLoading(true);
    try {
      const rows = await modelSyncApi.uploadHistory({ ...nextFilters, limit: 100, latest: latestUploadsActive ? 1 : undefined });
      setUploadRows(rows);
    } catch (error) {
      setLocalStatus(displayError(error));
      setMessage(displayError(error), true);
    } finally {
      setUploadLoading(false);
    }
  };

  const loadLatestUploads = async () => {
    const nextActive = !latestUploadsActive;
    setLatestUploadsActive(nextActive);
    setUploadLimit(100);
    setUploadLoading(true);
    try {
      const rows = await modelSyncApi.uploadHistory({ ...uploadFilters, limit: 100, latest: nextActive ? 1 : undefined });
      setUploadRows(rows);
      setLocalStatus(nextActive ? '已切换为每个子系统仅显示最近一次上传记录' : '已恢复上传记录列表');
    } catch (error) {
      setLocalStatus(displayError(error));
      setMessage(displayError(error), true);
    } finally {
      setUploadLoading(false);
    }
  };

  const loadMoreUploads = async () => {
    const nextLimit = uploadLimit + 100;
    setUploadLimit(nextLimit);
    await loadUploads(uploadFilters, nextLimit);
  };

  const viewUploadDetails = async (row: any) => {
    setDetailBatch(row);
    setDetailRows([]);
    setDetailLoading(true);
    try {
      setDetailRows(await modelSyncApi.uploadFileHistory({ batchUid: row.batchUid, limit: 5000 }));
    } catch (error) {
      setMessage(displayError(error), true);
    } finally {
      setDetailLoading(false);
    }
  };

  return (
    <section className="ms-records">
      <div className="ms-card">
        <h3>上传记录</h3>
        <div className="ms-upload-toolbar">
          <HistoryFilters data={data} value={uploadFilters} onChange={updateUploadFilters} personKey="uploadedBy" personLabel="上传人" />
          <span className="ms-upload-buttons">
            <button className={`ms-secondary${latestUploadsActive ? ' active' : ''}`} disabled={uploadLoading} onClick={loadLatestUploads}>最新记录</button>
            <button className="ms-secondary ms-icon-button" disabled={uploadLoading} onClick={loadMoreUploads}>加载更多（+100）</button>
          </span>
        </div>
        <UploadHistoryTable rows={uploadRows} loading={uploadLoading} compact onViewDetails={viewUploadDetails} />
      </div>
      <div className="ms-card">
        <h3>模型号生成记录</h3>
        <div className="ms-number-history-tools">
          <HistoryFilters data={data} value={historyFilters} onChange={updateHistoryFilters} personKey={isAdmin ? 'createdBy' : ''} personLabel="创建人" />
          <span className="ms-history-buttons">
            <button className="ms-secondary ms-icon-button" disabled={historyLoading} onClick={exportHistory}>
              <Download size={16} />导出表格
            </button>
            <button className="ms-secondary ms-icon-button" disabled={historyLoading} onClick={loadMore}>加载更多（+100）</button>
          </span>
        </div>
        <NumberHistoryTable rows={historyRows} loading={historyLoading} />
      </div>
      {localStatus && <div className="ms-local-status">{localStatus}</div>}
      {detailBatch && (
        <div className="ms-precheck-dialog" role="dialog" aria-modal="true" aria-label="上传明细">
          <div className="ms-precheck-card ms-upload-detail-dialog">
            <div className="ms-result-head">
              <div>
                <h3>上传明细</h3>
                <span className="ms-muted">{detailBatch.project} / {detailBatch.system} / {detailBatch.subsystem}</span>
              </div>
              <button className="ms-row-action ms-icon-button" onClick={() => setDetailBatch(null)}><X size={16} />关闭</button>
            </div>
            <div className="ms-table-wrap ms-table-rows-20">
              <table className="ms-table">
                <thead>
                  <tr>
                    <th>序号</th>
                    <th>模型号/标准件</th>
                    <th>版本号</th>
                    <th>类型</th>
                    <th>项目</th>
                    <th>系统</th>
                    <th>子系统</th>
                    <th>文件名</th>
                    <th>状态</th>
                    <th>时间</th>
                    <th>上传人</th>
                  </tr>
                </thead>
                <tbody>
                  {!detailRows.length ? (
                    <tr><td colSpan={11} className="ms-table-empty">{detailLoading ? '正在加载上传明细...' : '暂无上传明细'}</td></tr>
                  ) : detailRows.map((row, idx) => (
                    <tr key={`${row.batchUid}-${row.modelKey}-${row.fileName}-${idx}`}>
                      <td>{idx + 1}</td>
                      <td>{row.modelKey || '-'}</td>
                      <td>{formatModelVersion(row.version)}</td>
                      <td>{row.fileKind === 'standard' ? '标准件' : '模型号'}</td>
                      <td>{row.project || '-'}</td>
                      <td>{row.system || '-'}</td>
                      <td>{row.subsystem || '-'}</td>
                      <td>{row.fileName || '-'}</td>
                      <td>{uploadStatusLabel(row.status)}</td>
                      <td>{formatTime(row.uploadedAt)}</td>
                      <td>{row.uploadedBy || '-'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}

function ModelManagePanel({ data, setMessage, exportRef }: any) {
  const [filters, setFilters] = useState<any>({});
  const [state, setState] = useState<any>({ components: [], nodes: [], newCandidates: [], existingMasters: [], statuses: [] });
  const [loading, setLoading] = useState(false);
  const [selectedTaskId, setSelectedTaskId] = useState('');
  const [taskDialogOpen, setTaskDialogOpen] = useState(false);
  const [taskName, setTaskName] = useState('');
  const [deleteTaskOpen, setDeleteTaskOpen] = useState(false);
  const [deletingTask, setDeletingTask] = useState(false);
  const exportingTask = useRef(false);
  const [addDialog, setAddDialog] = useState<{ parentNodeId: string | null } | null>(null);
  const [addMode, setAddMode] = useState<'new' | 'reference' | 'custom'>('new');
  const [addType, setAddType] = useState('');
  const [referenceProject, setReferenceProject] = useState('');
  const [referenceSubsystem, setReferenceSubsystem] = useState('');
  const [selectedNewNumbers, setSelectedNewNumbers] = useState<string[]>([]);
  const [selectedMasterIds, setSelectedMasterIds] = useState<string[]>([]);
  const [customModelNumber, setCustomModelNumber] = useState('');
  const [selectedRows, setSelectedRows] = useState<Set<string>>(new Set());
  const [lastClickedId, setLastClickedId] = useState<string | null>(null);
  const [expandedNodes, setExpandedNodes] = useState<Set<string>>(new Set());
  const [dragOver, setDragOver] = useState<{ nodeId: string; position: 'before' | 'child' | 'after' } | null>(null);
  const [sortCol, setSortCol] = useState<string | null>(null);
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc');
  const [sortSnapshot, setSortSnapshot] = useState<Record<string, string[]>>({});
  const [colW1, setColW1] = useState(360);
  const [colW2, setColW2] = useState(200);
  const [colW5, setColW5] = useState(150);
  const defaultTaskKey = `modelManageDefaultTask:${data?.user?.id || 'current'}`;
  useEscapeClose(Boolean(addDialog || taskDialogOpen || deleteTaskOpen), () => {
    if (addDialog) setAddDialog(null);
    else if (deleteTaskOpen) setDeleteTaskOpen(false);
    else setTaskDialogOpen(false);
  });

  const tasks = asArray<any>(state.components);
  const nodes = asArray<any>(state.nodes);
  const statuses = asArray<string>(state.statuses);
  const selectedTask = tasks.find((item) => item.id === selectedTaskId);

  const buildSortSnapshot = (sourceNodes: any[], column: string, direction: 'asc' | 'desc') => {
    const groups = new Map<string, any[]>();
    asArray<any>(sourceNodes).forEach((item) => {
      const key = item.parentNodeId || '__root__';
      const list = groups.get(key) || [];
      list.push(item);
      groups.set(key, list);
    });
    const snapshot: Record<string, string[]> = {};
    groups.forEach((list, key) => {
      snapshot[key] = [...list]
        .sort((a, b) => {
          const va = String(a[column] ?? '').toLowerCase();
          const vb = String(b[column] ?? '').toLowerCase();
          const result = va.localeCompare(vb);
          return direction === 'asc' ? result : -result;
        })
        .map((item) => item.id);
    });
    return snapshot;
  };

  const applyNodeMove = (
    sourceNodes: any[],
    nodeIds: string[],
    target: any,
    activeSortCol: string | null,
    activeSortSnapshot: Record<string, string[]>,
  ) => {
    const moving = new Set(nodeIds);
    const targetParentId = target.position === 'before' || target.position === 'after'
      ? (sourceNodes.find((item) => item.id === target.targetNodeId)?.parentNodeId || null)
      : (target.parentNodeId || null);
    const unchanged = sourceNodes.filter((item) => !moving.has(item.id));
    const movedNodes = nodeIds
      .map((id) => sourceNodes.find((item) => item.id === id))
      .filter(Boolean)
      .map((item) => ({ ...item, componentId: target.componentId, parentNodeId: targetParentId }));
    const targetGroupKey = targetParentId || '__root__';
    const targetSnapshot = activeSortCol ? activeSortSnapshot[targetGroupKey] : null;
    const targetSnapshotOrder = new Map(asArray<string>(targetSnapshot).map((id, index) => [id, index]));
    const siblingIds = unchanged
      .filter((item) => item.componentId === target.componentId && (item.parentNodeId || null) === targetParentId)
      .sort((a, b) => {
        if (targetSnapshot?.length) {
          const ai = targetSnapshotOrder.has(a.id) ? Number(targetSnapshotOrder.get(a.id)) : Number.MAX_SAFE_INTEGER;
          const bi = targetSnapshotOrder.has(b.id) ? Number(targetSnapshotOrder.get(b.id)) : Number.MAX_SAFE_INTEGER;
          if (ai !== bi) return ai - bi;
        }
        return Number(a.sortOrder || 0) - Number(b.sortOrder || 0);
      })
      .map((item) => item.id);
    let insertIndex = siblingIds.length;
    if ((target.position === 'before' || target.position === 'after') && target.targetNodeId) {
      const targetIndex = siblingIds.indexOf(target.targetNodeId);
      if (targetIndex >= 0) insertIndex = target.position === 'before' ? targetIndex : targetIndex + 1;
    }
    const finalOrder = [...siblingIds.slice(0, insertIndex), ...nodeIds, ...siblingIds.slice(insertIndex)];
    const orderById = new Map(finalOrder.map((id, index) => [id, (index + 1) * 10]));
    const nextNodes = [...unchanged, ...movedNodes]
      .map((item) => orderById.has(item.id) ? { ...item, sortOrder: orderById.get(item.id) } : item);
    return { nodes: nextNodes, siblingOrder: finalOrder, targetGroupKey };
  };

  const moveSortSnapshot = (
    snapshot: Record<string, string[]>,
    nodeIds: string[],
    targetGroupKey: string,
    siblingOrder: string[],
  ) => {
    const moved = new Set(nodeIds);
    const next = Object.fromEntries(
      Object.entries(snapshot).map(([key, ids]) => [key, ids.filter((id) => !moved.has(id))]),
    );
    next[targetGroupKey] = siblingOrder;
    return next;
  };

  const taskScopeFilters = (task: any, base: any = filters) => {
    const project = asArray<any>(data?.projects).find((item) => item.code === task?.projectCode);
    const system = asArray<any>(data?.systems).find((item) => item.projectId === project?.id && item.code === task?.systemCode);
    const subsystem = asArray<any>(data?.subsystems).find((item) => item.systemId === system?.id && item.code === task?.subsystemCode);
    return { ...base, projectId: project?.id || '', systemId: system?.id || '', subsystemId: subsystem?.id || '' };
  };

  const load = async (nextFilters = filters, keepTaskId = selectedTaskId) => {
    setLoading(true);
    try {
      const result = await modelSyncApi.modelManagement({ ...nextFilters, componentId: keepTaskId || nextFilters.componentId || '' });
      setState(result);
      if (keepTaskId && !asArray<any>(result.components).some((item) => item.id === keepTaskId)) {
        setSelectedTaskId('');
      }
    } catch (error) {
      setMessage(displayError(error), true);
    } finally {
      setLoading(false);
    }
  };

  const initialExpandDone = useRef(false);

  useEffect(() => {
    const saved = window.localStorage.getItem(defaultTaskKey);
    let initialFilters: any = {};
    let initialTaskId = '';
    if (saved) {
      try {
        const parsed = JSON.parse(saved);
        if (parsed?.id) {
          initialTaskId = parsed.id;
          initialFilters = parsed.filters || {};
          setFilters(initialFilters);
        }
      } catch { /* ignore */ }
    }
    load(initialFilters, initialTaskId).catch((error) => setMessage(displayError(error), true));
    if (initialTaskId) setSelectedTaskId(initialTaskId);
  }, []);

  useEffect(() => {
    if (initialExpandDone.current) return;
    const parentIds = new Set(asArray<any>(state.nodes).map((n: any) => n.parentNodeId).filter(Boolean));
    if (parentIds.size) { setExpandedNodes(new Set(parentIds)); initialExpandDone.current = true; }
  }, [state.nodes]);

  const updateFilters = async (nextFilters: any) => {
    setFilters(nextFilters);
    await load(nextFilters, '');
  };

  const selectTask = async (value: string) => {
    if (value === '__new__') {
      setTaskDialogOpen(true);
      return;
    }
    setSelectedTaskId(value);
    const task = tasks.find((item: any) => item.id === value);
    const next = task ? taskScopeFilters(task) : filters;
    setFilters(next);
    await load(next, value);
  };

  const createTask = async () => {
    try {
      if (!taskName.trim()) throw new Error('请输入任务块名称');
      const created = await modelSyncApi.createModelManageComponent({ ...filters, name: taskName.trim() });
      setTaskName('');
      setTaskDialogOpen(false);
      if (created?.id) setSelectedTaskId(created.id);
      await load(filters, created?.id);
      setMessage('任务块已创建');
    } catch (error) {
      setMessage(displayError(error), true);
    }
  };

  const deleteTask = async () => {
    if (!selectedTask || deletingTask) return;
    setDeletingTask(true);
    try {
      const result = await modelSyncApi.deleteModelManageComponent(selectedTask.id);
      const removed = new Set<string>(asArray<string>(result.deletedComponentIds));
      const saved = window.localStorage.getItem(defaultTaskKey);
      if (saved) {
        let defaultId = saved;
        try { defaultId = JSON.parse(saved)?.id || saved; } catch { /* legacy task ID */ }
        if (removed.has(defaultId)) window.localStorage.removeItem(defaultTaskKey);
      }
      setSelectedTaskId('');
      setSelectedRows(new Set());
      setDeleteTaskOpen(false);
      await load(filters, '');
      setMessage(`任务块已删除，已移除 ${result.deletedNodes || 0} 条记录`);
    } catch (error) {
      setMessage(displayError(error), true);
    } finally {
      setDeletingTask(false);
    }
  };

  useEffect(() => {
    exportRef.current = async () => {
      if (!selectedTask) { setMessage('请先选择需要导出的任务块', true); return; }
      if (exportingTask.current) return;
      exportingTask.current = true;
      setMessage('正在导出任务块...');
      try {
        const result = await modelSyncApi.modelManagement({
          ...taskScopeFilters(selectedTask), status: '', componentId: selectedTask.id,
        });
        if (!asArray<any>(result.components).some((item) => item.id === selectedTask.id)) {
          throw new Error('任务块读取失败，请刷新后重试');
        }
        const localNodes = new Map(nodes.map((node) => [node.id, node]));
        const exportNodes = asArray<any>(result.nodes).map((node) => ({
          ...node, notes: localNodes.get(node.id)?.notes ?? node.notes,
        }));
        const workbook = createTaskWorkbook(selectedTask, exportNodes, sortCol ? sortSnapshot : {});
        downloadWorkbook(workbook, taskExportFilename(selectedTask));
        setMessage('任务块已导出为 XLSX');
      } catch (error) {
        setMessage(displayError(error), true);
      } finally {
        exportingTask.current = false;
      }
    };
    return () => { exportRef.current = null; };
  }, [selectedTask, filters, nodes, sortCol, sortSnapshot, exportRef]);

  const saveDefaultTask = () => {
    if (!selectedTaskId) {
      setMessage('请先选择任务块', true);
      return;
    }
    window.localStorage.setItem(defaultTaskKey, JSON.stringify({ id: selectedTaskId, filters: taskScopeFilters(selectedTask) }));
    setMessage('默认任务块已保存');
  };

  const useDefaultTask = () => {
    const saved = window.localStorage.getItem(defaultTaskKey);
    let parsed: any = null;
    try { parsed = JSON.parse(String(saved || '{}')); } catch { parsed = { id: saved }; }
    if (!parsed?.id) {
      setMessage('暂无可用默认任务块，请先选择并保存', true);
      return;
    }
    setSelectedTaskId(parsed.id);
    const task = tasks.find((item: any) => item.id === parsed.id);
    const next = parsed.filters || (task ? taskScopeFilters(task) : filters);
    setFilters(next);
    load(next, parsed.id).catch((error) => setMessage(displayError(error), true));
    setMessage('已切换到默认任务块');
  };

  const openAddDialog = (parentNodeId: string | null = null) => {
    if (!selectedTaskId) {
      setMessage('请先选择任务块', true);
      return;
    }
    setAddDialog({ parentNodeId });
    setAddMode('new');
    setAddType('');
    setReferenceProject(String(selectedTask?.projectCode || selectedTask?.projectName || ''));
    setReferenceSubsystem(String(selectedTask?.subsystemCode || selectedTask?.subsystemName || ''));
    setSelectedNewNumbers([]);
    setSelectedMasterIds([]);
    setCustomModelNumber('');
  };

  const removeNodeTreeIds = (allNodes: any[], rootId: string) => {
    const ids = new Set<string>([rootId]);
    let changed = true;
    while (changed) {
      changed = false;
      allNodes.forEach((item) => {
        if (!ids.has(item.id) && ids.has(item.parentNodeId)) {
          ids.add(item.id);
          changed = true;
        }
      });
    }
    return ids;
  };

  const upsertNodes = (incomingNodes: any[]) => {
    const validNodes = incomingNodes.filter(Boolean);
    if (!validNodes.length) return;
    setState((prev: any) => {
      const byId = new Map(asArray<any>(prev.nodes).map((item) => [item.id, item]));
      validNodes.forEach((item) => byId.set(item.id, item));
      const newModelNumbers = new Set(validNodes.filter((item) => item.isMasterNode).map((item) => item.modelNumber));
      const existingMasterIds = new Set(asArray<any>(prev.existingMasters).map((item) => item.id));
      const appendedMasters = validNodes
        .filter((item) => item.isMasterNode && !existingMasterIds.has(item.masterId))
        .map((item) => ({
          id: item.masterId,
          modelNumber: item.modelNumber,
          project: item.projectName,
          system: item.systemName,
          subsystem: item.subsystemName,
          projectCode: item.projectCode,
          systemCode: item.systemCode,
          subsystemCode: item.subsystemCode,
          description: item.description,
          status: item.status,
          type: item.type,
        }));
      return {
        ...prev,
        nodes: Array.from(byId.values()),
        newCandidates: asArray<any>(prev.newCandidates).filter((item) => !newModelNumbers.has(item.modelNumber)),
        existingMasters: [...appendedMasters, ...asArray<any>(prev.existingMasters)],
      };
    });
  };

  const removeNodesByIds = (ids: Set<string>) => {
    if (!ids.size) return;
    setState((prev: any) => ({
      ...prev,
      nodes: asArray<any>(prev.nodes).filter((item) => !ids.has(item.id)),
    }));
  };

  const optimisticNewNode = (item: any, parentNodeId: string | null, index: number) => ({
    id: `temp-${Date.now()}-${index}`,
    componentId: selectedTaskId,
    parentNodeId,
    masterId: `temp-master-${item.modelNumber}`,
    isMasterNode: true,
    sortOrder: Date.now() + index,
    modelNumber: item.modelNumber,
    projectCode: selectedTask?.projectCode,
    projectName: item.project || selectedTask?.projectName,
    systemCode: selectedTask?.systemCode,
    systemName: item.system || selectedTask?.systemName,
    subsystemCode: selectedTask?.subsystemCode,
    subsystemName: item.subsystem || selectedTask?.subsystemName,
    type: item.type,
    description: '',
    status: 'Create',
    systemStatus: '保存中',
  });

  const optimisticReferenceNode = (item: any, parentNodeId: string | null, index: number) => ({
    id: `temp-${Date.now()}-${index}`,
    componentId: selectedTaskId,
    parentNodeId,
    masterId: item.id,
    isMasterNode: false,
    sortOrder: Date.now() + index,
    modelNumber: item.modelNumber,
    projectCode: item.projectCode || selectedTask?.projectCode,
    projectName: item.project || selectedTask?.projectName,
    systemCode: item.systemCode || selectedTask?.systemCode,
    systemName: item.system || selectedTask?.systemName,
    subsystemCode: item.subsystemCode || selectedTask?.subsystemCode,
    subsystemName: item.subsystem || selectedTask?.subsystemName,
    type: item.type,
    description: item.description,
    status: item.status,
    systemStatus: '保存中',
  });

  const optimisticCustomNode = (modelNumber: string, parentNodeId: string | null) => ({
    id: `temp-${Date.now()}-custom`,
    componentId: selectedTaskId,
    parentNodeId,
    masterId: `temp-master-${modelNumber}`,
    isMasterNode: true,
    sortOrder: Date.now(),
    modelNumber,
    projectCode: selectedTask?.projectCode,
    projectName: selectedTask?.projectName,
    systemCode: selectedTask?.systemCode,
    systemName: selectedTask?.systemName,
    subsystemCode: selectedTask?.subsystemCode,
    subsystemName: selectedTask?.subsystemName,
    type: '自定义零件',
    description: '',
    status: 'Create',
    systemStatus: '保存中',
  });

  const addRecords = async () => {
    const parentNodeId = addDialog?.parentNodeId || null;
    const cleanCustomModelNumber = customModelNumber.trim();
    const selectedItems = addMode === 'new'
      ? asArray<any>(state.newCandidates).filter((item) => selectedNewNumbers.includes(item.modelNumber))
      : asArray<any>(state.existingMasters).filter((item) => selectedMasterIds.includes(item.id));
    const optimisticNodes = addMode === 'custom'
      ? (cleanCustomModelNumber ? [optimisticCustomNode(cleanCustomModelNumber, parentNodeId)] : [])
      : selectedItems.map((item, index) => addMode === 'new'
        ? optimisticNewNode(item, parentNodeId, index)
        : optimisticReferenceNode(item, parentNodeId, index));
    const optimisticIds = new Set(optimisticNodes.map((item) => item.id));
    try {
      if (!selectedTaskId) throw new Error('请先选择任务块');
      let results: any[] = [];
      if (addMode === 'new') {
        if (!selectedNewNumbers.length) throw new Error('请选择模型号');
        upsertNodes(optimisticNodes);
        setAddDialog(null);
        setMessage('记录已添加，正在保存...');
        results = await Promise.all(selectedNewNumbers.map((modelNumber) =>
          modelSyncApi.createModelManageRecord({ componentId: selectedTaskId, parentNodeId, modelNumber })
        ));
      } else if (addMode === 'reference') {
        if (!selectedMasterIds.length) throw new Error('请选择已有记录');
        upsertNodes(optimisticNodes);
        setAddDialog(null);
        setMessage('记录已添加，正在保存...');
        results = await Promise.all(selectedMasterIds.map((masterId) =>
          modelSyncApi.createModelManageReference({ componentId: selectedTaskId, parentNodeId, masterId })
        ));
      } else {
        if (!cleanCustomModelNumber) throw new Error('请输入自定义模型号');
        upsertNodes(optimisticNodes);
        setAddDialog(null);
        setCustomModelNumber('');
        setMessage('记录已添加，正在保存...');
        results = [await modelSyncApi.createModelManageRecord({
          componentId: selectedTaskId,
          parentNodeId,
          modelNumber: cleanCustomModelNumber,
          customPart: true,
        })];
      }
      removeNodesByIds(optimisticIds);
      upsertNodes(results.map((item) => item.node));
      setMessage('记录已保存');
    } catch (error) {
      removeNodesByIds(optimisticIds);
      setMessage(displayError(error), true);
    }
  };

  const updateMaster = async (node: any, patch: any) => {
    const previous = { description: node.description, status: node.status, notes: node.notes };
    const nextPatch = { description: node.description, status: node.status, notes: node.notes, ...patch };
    try {
      if (!node.isMasterNode) return;
      const hasChanged = ['description', 'status', 'notes'].some((key) => String((nextPatch as any)[key] ?? '') !== String((node as any)[key] ?? ''));
      if (!hasChanged) return;
      setState((prev: any) => ({
        ...prev,
        nodes: asArray<any>(prev.nodes).map((item) => item.masterId === node.masterId ? { ...item, description: nextPatch.description, status: nextPatch.status, notes: nextPatch.notes } : item),
        existingMasters: asArray<any>(prev.existingMasters).map((item) => item.id === node.masterId ? { ...item, description: nextPatch.description, status: nextPatch.status, notes: nextPatch.notes } : item),
      }));
      const result = await modelSyncApi.updateModelManageMaster(node.masterId, nextPatch);
      setState((prev: any) => ({
        ...prev,
        nodes: asArray<any>(prev.nodes).map((item) => item.masterId === node.masterId ? { ...item, description: result.description, status: result.status, notes: result.notes || nextPatch.notes } : item),
        existingMasters: asArray<any>(prev.existingMasters).map((item) => item.id === node.masterId ? { ...item, description: result.description, status: result.status, notes: result.notes || nextPatch.notes } : item),
      }));
      setMessage('记录已更新');
    } catch (error) {
      setState((prev: any) => ({
        ...prev,
        nodes: asArray<any>(prev.nodes).map((item) => item.masterId === node.masterId ? { ...item, ...previous } : item),
        existingMasters: asArray<any>(prev.existingMasters).map((item) => item.id === node.masterId ? { ...item, ...previous } : item),
      }));
      setMessage(displayError(error), true);
    }
  };

  const deleteNode = async (node: any) => {
    const previousNodes = asArray<any>(state.nodes);
    const previousMasters = asArray<any>(state.existingMasters);
    try {
      setState((prev: any) => {
        const deletedIds = removeNodeTreeIds(asArray<any>(prev.nodes), node.id);
        return {
          ...prev,
          nodes: asArray<any>(prev.nodes).filter((item) => !deletedIds.has(item.id)),
          existingMasters: node.isMasterNode
            ? asArray<any>(prev.existingMasters).filter((item) => item.id !== node.masterId)
          : prev.existingMasters,
        };
      });
      const result = await modelSyncApi.deleteModelManageNode(node.id);
      if (result?.releasedCandidate) {
        setState((prev: any) => {
          const candidates = asArray<any>(prev.newCandidates);
          const withoutReleased = candidates.filter((item) => item.modelNumber !== result.releasedCandidate.modelNumber);
          return { ...prev, newCandidates: [result.releasedCandidate, ...withoutReleased] };
        });
      }
      setMessage('记录已删除');
    } catch (error) {
      setState((prev: any) => ({ ...prev, nodes: previousNodes, existingMasters: previousMasters }));
      setMessage(displayError(error), true);
    }
  };

  const copyFileName = async (node: any) => {
    const name = `${node.modelNumber}${node.description ? `_${node.description}` : ''}`;
    await navigator.clipboard.writeText(name);
    setMessage(`已复制：${name}`);
  };

  const moveNodes = async (nodeIds: string[], target: { componentId: string; parentNodeId: string | null; targetNodeId?: string | null; position?: 'before' | 'child' | 'after' | 'end' }) => {
    const previousNodes = asArray<any>(state.nodes);
    const previousSortSnapshot = sortSnapshot;
    const movePlan = applyNodeMove(previousNodes, nodeIds, target, sortCol, sortSnapshot);
    try {
      setState((prev: any) => ({
        ...prev,
        nodes: movePlan.nodes,
      }));
      if (sortCol) {
        setSortSnapshot(moveSortSnapshot(sortSnapshot, nodeIds, movePlan.targetGroupKey, movePlan.siblingOrder));
      }
      setSelectedRows(new Set());
      setMessage('记录已移动，正在保存...');
      const result = await modelSyncApi.moveModelManageNodes({ ...target, nodeIds, siblingOrder: movePlan.siblingOrder });
      upsertNodes(asArray<any>(result.nodes));
      if (target.parentNodeId) setExpandedNodes((prev: Set<string>) => new Set([...prev, target.parentNodeId as string]));
      setMessage('记录已保存');
    } catch (error) {
      setState((prev: any) => ({ ...prev, nodes: previousNodes }));
      setSortSnapshot(previousSortSnapshot);
      setMessage(displayError(error), true);
    }
  };

  const copyNodes = async (nodeIds: string[], target: { componentId: string; parentNodeId: string | null; sortOrder?: number }) => {
    try {
      if (!selectedTaskId) throw new Error('请先选择任务块');
      const srcNodes = asArray<any>(state.nodes).filter((n: any) => nodeIds.includes(n.id));
      const masterIds = [...new Set(srcNodes.map((n: any) => n.masterId).filter(Boolean))];
      if (!masterIds.length) throw new Error('未找到可复制的记录');
      setMessage('正在复制记录...');
      const results = await Promise.all(masterIds.map((masterId: string) =>
        modelSyncApi.createModelManageReference({ componentId: selectedTaskId, parentNodeId: target.parentNodeId, masterId })
      ));
      upsertNodes(results.map((item: any) => item.node));
      if (target.parentNodeId) setExpandedNodes((prev: Set<string>) => new Set([...prev, target.parentNodeId as string]));
      setMessage(`已复制 ${masterIds.length} 条记录`);
    } catch (error) {
      setMessage(displayError(error), true);
    }
  };

  const referenceProjectOptions = Array.from(new Map(
    [
      ...(selectedTask ? [{
        projectCode: selectedTask.projectCode,
        project: selectedTask.projectName,
      }] : []),
      ...asArray<any>(state.existingMasters),
    ].map((item) => [
      String(item.projectCode || item.project),
      { value: String(item.projectCode || item.project), label: item.project },
    ]),
  ).values()).sort((left: any, right: any) => String(left.label).localeCompare(String(right.label), 'zh-CN', { numeric: true }));
  const referenceSubsystemOptions = Array.from(new Map(
    [
      ...(selectedTask ? [{
        projectCode: selectedTask.projectCode,
        project: selectedTask.projectName,
        subsystemCode: selectedTask.subsystemCode,
        subsystem: selectedTask.subsystemName,
      }] : []),
      ...asArray<any>(state.existingMasters),
    ]
      .filter((item) => !referenceProject || String(item.projectCode || item.project) === referenceProject)
      .map((item) => [
        String(item.subsystemCode || item.subsystem),
        { value: String(item.subsystemCode || item.subsystem), label: item.subsystem },
      ]),
  ).values()).sort((left: any, right: any) => String(left.label).localeCompare(String(right.label), 'zh-CN', { numeric: true }));
  const rawAddOptions = addMode === 'new'
    ? asArray<any>(state.newCandidates).filter((item) => !addType || item.type === addType)
    : asArray<any>(state.existingMasters).filter((item) =>
      (!addType || item.type === addType)
      && (!referenceProject || String(item.projectCode || item.project) === referenceProject)
      && (!referenceSubsystem || String(item.subsystemCode || item.subsystem) === referenceSubsystem));
  const addOptions = Array.from(new Map(
    rawAddOptions.map((item: any) => [String(addMode === 'new' ? item.modelNumber : item.id), item]),
  ).values()).sort((left: any, right: any) =>
    String(left.modelNumber).localeCompare(String(right.modelNumber), 'zh-CN', { numeric: true, sensitivity: 'base' }));
  const typeOptions = Array.from(new Set([
    ...asArray<any>(state.newCandidates).map((item) => item.type),
    ...asArray<any>(state.existingMasters).map((item) => item.type),
  ].filter(Boolean)));
  const selectedAddValues = addMode === 'new' ? selectedNewNumbers : selectedMasterIds;
  const visibleAddValues = addOptions.map((item: any) => addMode === 'new' ? item.modelNumber : item.id);
  const allVisibleSelected = visibleAddValues.length > 0 && visibleAddValues.every((item) => selectedAddValues.includes(item));
  const toggleAddValue = (value: string, checked: boolean) => {
    const update = (previous: string[]) => checked
      ? Array.from(new Set([...previous, value]))
      : previous.filter((item) => item !== value);
    if (addMode === 'new') setSelectedNewNumbers(update);
    else setSelectedMasterIds(update);
  };
  const toggleVisibleAddValues = () => {
    const next = new Set(selectedAddValues);
    if (allVisibleSelected) visibleAddValues.forEach((item) => next.delete(item));
    else visibleAddValues.forEach((item) => next.add(item));
    const nextValues = Array.from(next);
    addMode === 'new' ? setSelectedNewNumbers(nextValues) : setSelectedMasterIds(nextValues);
  };

  const toggleExpand = (id: string) => {
    const next = new Set(expandedNodes);
    next.has(id) ? next.delete(id) : next.add(id);
    setExpandedNodes(next);
  };

  const toggleSort = (col: string) => {
    const nextDir = sortCol === col && sortDir === 'asc' ? 'desc' : 'asc';
    setSortCol(col);
    setSortDir(nextDir);
    setSortSnapshot(buildSortSnapshot(nodes, col, nextDir));
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => { if (e.key === 'Escape') setSelectedRows(new Set()); };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  return (
    <section className="ms-model-manage">
      <div className="ms-model-manage-tools">
        <div className="ms-manage-row">
          <TargetSelectors data={data} value={filters} onChange={(next: any) => updateFilters(next)} />
          <label>任务块
            <select value={selectedTaskId} onChange={(e) => selectTask(e.target.value)}>
              <option className="ms-create-option" value="__new__">+ 新建任务块</option>
              <option value="">请选择任务块</option>
              {tasks.map((item: any) => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select>
          </label>
          <label>状态
            <select value={filters.status || ''} onChange={(e) => updateFilters({ ...filters, status: e.target.value })}>
              <option value="">全部状态</option>
              {statuses.map((item) => <option key={item} value={item}>{item}</option>)}
            </select>
          </label>
          <button className="ms-secondary" disabled={!selectedTaskId} onClick={saveDefaultTask}>设为默认任务块</button>
          <button className="ms-secondary" onClick={useDefaultTask}>使用默认任务块</button>
          <button className="ms-secondary ms-icon-button" disabled={!selectedTaskId || loading || deletingTask} onClick={() => setDeleteTaskOpen(true)}><Trash2 size={16} />删除任务块</button>
        </div>
      </div>

      {deleteTaskOpen && (
        <div className="ms-precheck-dialog" role="dialog" aria-modal="true" aria-label="删除任务块">
          <div className="ms-precheck-card ms-manage-add-dialog">
            <div className="ms-result-head"><h3>删除任务块</h3><button className="ms-row-action" onClick={() => setDeleteTaskOpen(false)}>关闭</button></div>
            <p>确认删除任务块“{selectedTask?.name}”及其全部层级记录？此操作不可撤销，模型号生成记录和上传文件仍保留。</p>
            <p>如果块内主记录被其他任务块引用，需先移除外部引用或移动主记录。</p>
            <div className="ms-actions">
              <button className="ms-secondary" disabled={deletingTask} onClick={() => setDeleteTaskOpen(false)}>取消</button>
              <button className="ms-primary" disabled={deletingTask} onClick={deleteTask}>{deletingTask ? '正在删除...' : '确认删除'}</button>
            </div>
          </div>
        </div>
      )}

      {taskDialogOpen && (
        <div className="ms-precheck-dialog" role="dialog" aria-modal="true">
          <div className="ms-precheck-card ms-manage-add-dialog">
            <div className="ms-result-head">
              <h3>新建任务块</h3>
              <button className="ms-row-action" onClick={() => setTaskDialogOpen(false)}>关闭</button>
            </div>
            <div className="ms-manage-dialog-form">
              <div className="ms-inline-note">任务块将创建在当前选择的项目、系统、子系统范围内；同一子系统下不允许重名。</div>
              <label>任务块名称
                <input value={taskName} onChange={(e) => setTaskName(e.target.value)} placeholder="例如：机架任务块 / 传动分支" />
              </label>
              <div className="ms-actions"><button className="ms-primary" onClick={createTask}>创建</button></div>
            </div>
          </div>
        </div>
      )}

      {addDialog && (
        <div className="ms-precheck-dialog" role="dialog" aria-modal="true">
          <div className="ms-precheck-card ms-manage-add-dialog">
            <div className="ms-result-head">
              <h3>添加到任务块{addDialog.parentNodeId ? ' / 子项' : ''}</h3>
              <button className="ms-row-action" onClick={() => setAddDialog(null)}>关闭</button>
            </div>
            <div className="ms-config-tabs">
              <button className={addMode === 'new' ? 'active' : ''} onClick={() => setAddMode('new')}>新增模型号</button>
              <button className={addMode === 'reference' ? 'active' : ''} onClick={() => setAddMode('reference')}>复制已有记录</button>
              <button className={addMode === 'custom' ? 'active' : ''} onClick={() => setAddMode('custom')}>添加自定义零件</button>
            </div>
            <div className="ms-manage-dialog-form">
              {addMode === 'custom' ? (
                <label>自定义模型号
                  <input value={customModelNumber} onChange={(e) => setCustomModelNumber(e.target.value)} placeholder="请输入自定义零件模型号" />
                </label>
              ) : (
                <>
                  <div className={`ms-add-filter-row${addMode === 'reference' ? ' ms-add-filter-row-reference' : ''}`}>
                    <label>模型号类型
                      <select value={addType} onChange={(e) => setAddType(e.target.value)}>
                        <option value="">全部类型</option>
                        {typeOptions.map((item) => <option key={item} value={item}>{item}</option>)}
                      </select>
                    </label>
                    {addMode === 'reference' && (
                      <>
                        <label>项目
                          <select value={referenceProject} onChange={(e) => {
                            setReferenceProject(e.target.value);
                            setReferenceSubsystem('');
                          }}>
                            <option value="">全部项目</option>
                            {referenceProjectOptions.map((item: any) => <option key={item.value} value={item.value}>{item.label}</option>)}
                          </select>
                        </label>
                        <label>子系统
                          <select value={referenceSubsystem} onChange={(e) => setReferenceSubsystem(e.target.value)}>
                            <option value="">全部子系统</option>
                            {referenceSubsystemOptions.map((item: any) => <option key={item.value} value={item.value}>{item.label}</option>)}
                          </select>
                        </label>
                      </>
                    )}
                    <button className="ms-secondary ms-add-select-all" type="button" disabled={!visibleAddValues.length} onClick={toggleVisibleAddValues}>
                      {allVisibleSelected ? '取消全选' : '全选'}
                    </button>
                  </div>
                  <div className="ms-add-pool-list">
                    {addOptions.map((item: any) => {
                      const value = addMode === 'new' ? item.modelNumber : item.id;
                      return (
                        <label className="ms-add-pool-item" key={value}>
                          <input type="checkbox" checked={selectedAddValues.includes(value)} onChange={(e) => toggleAddValue(value, e.target.checked)} />
                          <span>{addMode === 'new'
                            ? `${item.modelNumber} / ${item.project} / ${item.system} / ${item.subsystem}`
                            : `${item.modelNumber} / ${item.project} / ${item.subsystem} / ${item.description || '未填写描述'} / ${item.status}`}</span>
                        </label>
                      );
                    })}
                    {!addOptions.length && <div className="ms-table-empty">暂无可添加记录</div>}
                  </div>
                </>
              )}
              <div className="ms-actions"><button className="ms-secondary" style={{ flex: '0 0 auto', padding: '4px 16px' }} onClick={() => setAddDialog(null)}>取消</button><button className="ms-primary" onClick={addRecords}>确认添加</button></div>
            </div>
          </div>
        </div>
      )}

      <ModelManageTree
        task={selectedTask}
        nodes={nodes}
        selectedRows={selectedRows}
        setSelectedRows={setSelectedRows}
        lastClickedId={lastClickedId}
        setLastClickedId={setLastClickedId}
        expandedNodes={expandedNodes}
        dragOver={dragOver}
        setDragOver={setDragOver}
        sortCol={sortCol}
        sortDir={sortDir}
        sortSnapshot={sortSnapshot}
        onToggleSort={toggleSort}
        colW1={colW1} setColW1={setColW1}
        colW2={colW2} setColW2={setColW2}
        colW5={colW5} setColW5={setColW5}
        onToggleExpand={toggleExpand}
        onAdd={openAddDialog}
        onCopyFileName={copyFileName}
        onMove={moveNodes}
        onCopy={copyNodes}
        onDelete={deleteNode}
        onUpdateMaster={updateMaster}
        loading={loading}
      />
    </section>
  );
}

function ModelManageTree({ task, nodes, selectedRows, setSelectedRows, lastClickedId, setLastClickedId, expandedNodes, dragOver, setDragOver, sortCol, sortDir, sortSnapshot, onToggleSort, onToggleExpand, onAdd, onCopyFileName, onMove, onCopy, onDelete, onUpdateMaster, loading, colW1, setColW1, colW2, setColW2, colW5, setColW5 }: any) {
  const autoScroll = useDragAutoScroll();
  const hoverExpand = useRef<{ id: string; timer: ReturnType<typeof setTimeout> } | null>(null);
  const clearHoverExpand = () => {
    if (hoverExpand.current) clearTimeout(hoverExpand.current.timer);
    hoverExpand.current = null;
  };
  useEffect(() => {
    window.addEventListener('dragend', clearHoverExpand);
    window.addEventListener('drop', clearHoverExpand);
    window.addEventListener('blur', clearHoverExpand);
    return () => {
      clearHoverExpand();
      window.removeEventListener('dragend', clearHoverExpand);
      window.removeEventListener('drop', clearHoverExpand);
      window.removeEventListener('blur', clearHoverExpand);
    };
  }, []);
  const childMap = useMemo(() => {
    const map = new Map<string, any[]>();
    asArray<any>(nodes).forEach((item) => {
      const key = item.parentNodeId || '__root__';
      const list = map.get(key) || [];
      list.push(item);
      map.set(key, list);
    });
    map.forEach((list, key) => {
      const snapshot = sortCol ? sortSnapshot?.[key] : null;
      if (snapshot?.length) {
        const order = new Map(snapshot.map((id: string, index: number) => [id, index]));
        list.sort((a: any, b: any) => {
          const ai = order.has(a.id) ? Number(order.get(a.id)) : Number.MAX_SAFE_INTEGER;
          const bi = order.has(b.id) ? Number(order.get(b.id)) : Number.MAX_SAFE_INTEGER;
          if (ai !== bi) return ai - bi;
          return Number(a.sortOrder || 0) - Number(b.sortOrder || 0);
        });
      } else {
        list.sort((a: any, b: any) => Number(a.sortOrder || 0) - Number(b.sortOrder || 0));
      }
    });
    return map;
  }, [nodes, sortCol, sortSnapshot]);
  const childrenOf = (parentId: string | null) => childMap.get(parentId || '__root__') || [];

  const allRowIds = useMemo(() => {
    const ids: string[] = [];
    const walk = (parentId: string | null) => {
      childrenOf(parentId).forEach((node) => {
        ids.push(node.id);
        if (expandedNodes.has(node.id)) walk(node.id);
      });
    };
    walk(null);
    return ids;
  }, [nodes, expandedNodes]);
  const rowIndexMap = useMemo(() => new Map(allRowIds.map((id, i) => [id, i])), [allRowIds]);

  const selectRow = (id: string, event: React.MouseEvent) => {
    if (event.ctrlKey || event.metaKey) {
      const next = new Set(selectedRows);
      next.has(id) ? next.delete(id) : next.add(id);
      setSelectedRows(next);
      setLastClickedId(id);
    } else if (event.shiftKey && lastClickedId) {
      const start = rowIndexMap.get(lastClickedId) ?? 0;
      const end = rowIndexMap.get(id) ?? 0;
      const range = allRowIds.slice(Math.min(start, end), Math.max(start, end) + 1);
      setSelectedRows(new Set(range));
    } else {
      setSelectedRows(new Set([id]));
      setLastClickedId(id);
    }
  };

  const renderNode = (node: any, depth = 0): React.ReactNode[] => {
    const childNodes = childrenOf(node.id);
    const hasChildren = childNodes.length > 0;
    const expanded = expandedNodes.has(node.id);
    const isSelected = selectedRows.has(node.id);
    const rows: React.ReactNode[] = [
      <tr
        key={node.id}
        onClick={(e) => { e.stopPropagation(); selectRow(node.id, e); }}
        onDragOver={(event) => {
          event.preventDefault();
          const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
          const y = event.clientY - rect.top;
          const h = rect.height;
          if (hasChildren && !expanded && y >= h * 0.3 && y <= h * 0.7) {
            if (hoverExpand.current?.id !== node.id) {
              clearHoverExpand();
              hoverExpand.current = { id: node.id, timer: setTimeout(() => {
                hoverExpand.current = null;
                onToggleExpand(node.id);
              }, 650) };
            }
          } else clearHoverExpand();
          if (y < h * 0.3) setDragOver({ nodeId: node.id, position: 'before' });
          else if (y > h * 0.7) setDragOver({ nodeId: node.id, position: 'after' });
          else setDragOver({ nodeId: node.id, position: 'child' });
        }}
        onDrop={(event) => {
          event.stopPropagation();
          event.preventDefault();
          autoScroll.stop();
          clearHoverExpand();
          setDragOver(null);
          const data = JSON.parse(event.dataTransfer.getData('application/json') || '{}');
          const ids = asArray<string>(data.ids)
            .filter((id) => id !== node.id)
            .sort((a, b) => (rowIndexMap.get(a) ?? 0) - (rowIndexMap.get(b) ?? 0));
          if (!ids.length || !task?.id) return;
          const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
          const y = event.clientY - rect.top;
          const h = rect.height;
          const target = y < h * 0.3 ? { componentId: task.id, parentNodeId: node.parentNodeId, targetNodeId: node.id, position: 'before' }
            : y > h * 0.7 ? { componentId: task.id, parentNodeId: node.parentNodeId, targetNodeId: node.id, position: 'after' }
            : { componentId: task.id, parentNodeId: node.id, targetNodeId: node.id, position: 'child' };
          if (event.ctrlKey) onCopy(ids, target); else onMove(ids, target);
        }}
        className={`${node.isMasterNode ? 'master' : 'reference'}${isSelected ? ' selected' : ''}${dragOver?.nodeId === node.id ? ` drag-over-${dragOver.position}` : ''}`}
      >
        <td style={{ paddingLeft: 12 + depth * 22 }}>
          <span className="ms-tree-cell">
            <span
              className="ms-row-drag-handle"
              draggable
              title="拖动移动"
              onClick={(e) => e.stopPropagation()}
              onDragStart={(event) => {
                event.stopPropagation();
                autoScroll.start(event.clientX, event.clientY);
                if (!isSelected) setSelectedRows(new Set([node.id]));
                const ids = (selectedRows.has(node.id) ? Array.from(selectedRows) : [node.id])
                  .sort((a, b) => (rowIndexMap.get(a) ?? 0) - (rowIndexMap.get(b) ?? 0));
                event.dataTransfer.setData('application/json', JSON.stringify({ ids }));
                event.dataTransfer.effectAllowed = 'move';
              }}
              onDragEnd={() => { autoScroll.stop(); clearHoverExpand(); setDragOver(null); }}
            >
              ::
            </span>
            {hasChildren ? (
              <button className="ms-tree-toggle" onClick={(e) => { e.stopPropagation(); onToggleExpand(node.id); }}>{expanded ? '▾' : '▸'}</button>
            ) : <span className="ms-tree-toggle" />}
            <span className="ms-tree-model-no">{node.modelNumber}</span>
            <button className="ms-tree-add-btn" onClick={(e) => { e.stopPropagation(); onAdd(node.id); }} title="添加子模型号">+</button>
          </span>
        </td>
        <td>{node.isMasterNode ? <input defaultValue={node.description || ''} onBlur={(event) => onUpdateMaster(node, { description: event.target.value })} onClick={(e) => e.stopPropagation()} /> : node.description || '-'}</td>
        <td>{node.type}</td>
        <td>{node.isMasterNode ? <select className={`ms-status-${node.status === 'UnderReview' ? 'under-review' : node.status.toLowerCase()}`} defaultValue={node.status} onChange={(event) => onUpdateMaster(node, { status: event.target.value })} onClick={(e) => e.stopPropagation()}>{['Create', 'Ready', 'UnderReview', 'Approve'].map((item) => <option key={item} value={item}>{item}</option>)}</select> : <span className={`ms-status-${node.status === 'UnderReview' ? 'under-review' : (node.status || '').toLowerCase()}`}>{node.status}</span>}</td>
        <td>{node.isMasterNode ? <input defaultValue={node.notes || ''} onBlur={(event) => onUpdateMaster(node, { notes: event.target.value })} onClick={(e) => e.stopPropagation()} placeholder="备注" /> : node.notes || '-'}</td>
        <td>{node.systemStatus}</td>
        <td onClick={(e) => e.stopPropagation()}>
          <button className="ms-manage-copy-btn" onClick={() => onCopyFileName(node)}>复制文件名</button>
          <button className="ms-manage-delete-btn" onClick={() => onDelete(node)}>删除</button>
        </td>
      </tr>,
    ];
    if (hasChildren && expanded) childNodes.forEach((child: any) => rows.push(...renderNode(child, depth + 1)));
    return rows;
  };

  const resizeCol = (setW: any, minW: number, curW: number) => {
    let startX = 0;
    const onMove = (e: MouseEvent) => { if (e.clientX !== startX) setW(Math.max(minW, curW + e.clientX - startX)); };
    const onUp = () => { document.removeEventListener('mousemove', onMove); document.removeEventListener('mouseup', onUp); };
    return (e: React.MouseEvent) => {
      e.preventDefault(); e.stopPropagation();
      startX = e.clientX;
      document.addEventListener('mousemove', onMove);
      document.addEventListener('mouseup', onUp);
    };
  };

  const SortBtn = ({ col }: { col: string }) => (
    <button className={`ms-sort-btn${sortCol === col ? ' active' : ''}`} onClick={(e) => { e.stopPropagation(); onToggleSort(col); }}>
      {sortCol === col ? (sortDir === 'asc' ? '▲' : '▼') : '⇅'}
    </button>
  );

  const roots = childrenOf(null);
  return (
    <div ref={autoScroll.ref} className="ms-model-manage-tree" onDragOver={(event) => event.preventDefault()} onClick={(e) => { if ((e.target as HTMLElement).closest('table')) return; setSelectedRows(new Set()); }}>
      <div className="ms-table-wrap ms-table-rows-20">
        <table className="ms-table ms-model-manage-table">
          <thead>
            <tr>
              <th style={{ width: colW1, minWidth: colW1 }}><div className="ms-th-inner">模型号 <button className="ms-tree-add-btn ms-tree-add-header" disabled={!task} onClick={() => onAdd(null)} title="添加模型号">+</button><SortBtn col="modelNumber" /><span className="ms-col-resize" onMouseDown={resizeCol(setColW1, 200, colW1)} /></div></th><th style={{ width: colW2, minWidth: colW2 }}><div className="ms-th-inner">描述（部件名称）<SortBtn col="description" /><span className="ms-col-resize" onMouseDown={resizeCol(setColW2, 120, colW2)} /></div></th><th><div className="ms-th-inner">类型<SortBtn col="type" /></div></th><th><div className="ms-th-inner">状态<SortBtn col="status" /></div></th><th style={{ width: colW5, minWidth: colW5 }}><div className="ms-th-inner">备注<SortBtn col="notes" /><span className="ms-col-resize" onMouseDown={resizeCol(setColW5, 80, colW5)} /></div></th><th><div className="ms-th-inner">系统状态<SortBtn col="systemStatus" /></div></th><th><div className="ms-th-inner">操作</div></th>
            </tr>
          </thead>
          <tbody
            onDragOver={(event) => { event.preventDefault(); }}
            onDragLeave={() => setDragOver(null)}
            onDrop={(event) => {
              event.preventDefault();
              autoScroll.stop();
              clearHoverExpand();
              setDragOver(null);
              const data = JSON.parse(event.dataTransfer.getData('application/json') || '{}');
              const ids = asArray<string>(data.ids).sort((a, b) => (rowIndexMap.get(a) ?? 0) - (rowIndexMap.get(b) ?? 0));
              if (ids.length && task?.id) onMove(ids, { componentId: task.id, parentNodeId: null, position: 'end' });
            }}
          >
            {!task ? <tr><td colSpan={7} className="ms-table-empty">请选择任务块</td></tr>
              : !roots.length ? <tr><td colSpan={7} className="ms-table-empty">{loading ? '正在加载模型号管理树...' : '当前任务块暂无模型号，点击上方"添加模型号"按钮开始'}</td></tr>
              : roots.flatMap((root: any) => renderNode(root))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
function ConfigPanel({ data, refresh, setMessage }: any) {
  const [activeTab, setActiveTab] = useState<'projects' | 'systems' | 'subsystems' | 'members'>('projects');
  const [project, setProject] = useState({ name: '', code: '', allowedExtensions: '.prt', isActive: true });
  const [system, setSystem] = useState({ projectId: '', name: '', code: '' });
  const [subsystem, setSubsystem] = useState({ id: '', systemId: '', name: '', code: '' });
  const [systemUploaderIds, setSystemUploaderIds] = useState<Set<string>>(new Set());
  const [subsystemUploaderIds, setSubsystemUploaderIds] = useState<Set<string>>(new Set());
  const [subsystemProjectId, setSubsystemProjectId] = useState('');
  const [memberDrafts, setMemberDrafts] = useState<Record<string, Set<string>>>({});
  const [uploaderDrafts, setUploaderDrafts] = useState<Record<string, Set<string>>>({});
  const [selectedProjectId, setSelectedProjectId] = useState('');
  const [pasteOpen, setPasteOpen] = useState(false);
  const [pastedText, setPastedText] = useState('');
  const [pasteStatus, setPasteStatus] = useState<'idle' | 'loading' | 'error' | 'success'>('idle');
  const [pasteMessage, setPasteMessage] = useState('');
  const [projectExportDialog, setProjectExportDialog] = useState<null | 'download' | 'nx'>(null);
  const [projectExportIds, setProjectExportIds] = useState<string[]>([]);
  const [projectExportPath, setProjectExportPath] = useState('\\\\10.10.24.200\\Public\\Tokamak_Project\\ENS_NX_Tools\\templates\\DrawingPropertyAssistant\\project_configs');
  const [projectExporting, setProjectExporting] = useState(false);
  const canToggleProjectActive = data?.user?.role === 'Superadmin';
  useEscapeClose(Boolean(projectExportDialog || pasteOpen), () => {
    if (projectExportDialog) {
      setProjectExportDialog(null);
      return;
    }
    setPasteOpen(false);
    setPastedText('');
    setPasteStatus('idle');
    setPasteMessage('');
  });

  const save = async (fn: Promise<any>, label: string) => {
    try {
      await fn;
      setMessage(`${label}已保存`);
      await refresh();
    } catch (error) {
      setMessage(displayError(error), true);
    }
  };

  useEffect(() => {
    const next: Record<string, Set<string>> = {};
    asArray<any>(data?.projects).forEach((p) => {
      next[p.id] = new Set(
        asArray<any>(data?.projectMembers)
          .filter((m) => m.projectId === p.id)
          .map((m) => m.userId),
      );
    });
    setMemberDrafts(next);
    const nextUploaders: Record<string, Set<string>> = {};
    asArray<any>(data?.subsystemUploaders).forEach((item) => {
      if (!nextUploaders[item.scopeKey]) nextUploaders[item.scopeKey] = new Set<string>();
      nextUploaders[item.scopeKey].add(item.userId);
    });
    setUploaderDrafts(nextUploaders);
    if (!selectedProjectId && asArray<any>(data?.projects)[0]) setSelectedProjectId(asArray<any>(data.projects)[0].id);
  }, [data?.projects, data?.projectMembers, data?.subsystemUploaders]);

  const saveProjectConfig = async () => {
    const code = String(project.code || '').trim().toUpperCase();
    const name = String(project.name || '').trim();
    const existing = asArray<any>(data?.projects).find((item) => String(item.code || '').toUpperCase() === code);
    if (existing && existing.id !== selectedProjectId) {
      window.alert(`项目代号 ${code} 已被项目「${existing.name}」占用。如是新建项目，需更换项目代号。`);
      return;
    }
    let confirmNameChange = false;
    if (existing && String(existing.name || '') !== name) {
      confirmNameChange = window.confirm(`项目代号 ${code} 已被项目「${existing.name}」占用，请确认是否将项目名称更改为「${name}」？如是新建项目，需更换项目代号。`);
      if (!confirmNameChange) return;
    }
    await save(modelSyncApi.saveProject({
      ...project,
      name,
      code,
      allowedExtensions: project.allowedExtensions.split(','),
      isActive: project.isActive,
      confirmNameChange,
    }), '项目');
  };

  const toggleFormUploader = (setter: React.Dispatch<React.SetStateAction<Set<string>>>, userId: string, checked: boolean) => {
    setter((previous) => {
      const next = new Set(previous);
      if (checked) next.add(userId);
      else next.delete(userId);
      return next;
    });
  };

  const saveSystemConfig = async () => {
    try {
      const saved: any = await modelSyncApi.saveSystem(system);
      await modelSyncApi.setSubsystemUploaders({ systemId: saved.id, subsystemId: '__system__', userIds: Array.from(systemUploaderIds) });
      setMessage('一级系统及负责人已保存');
      await refresh();
    } catch (error) {
      setMessage(displayError(error), true);
    }
  };

  const saveSubsystemConfig = async () => {
    try {
      const saved: any = await modelSyncApi.saveSubsystem(subsystem);
      await modelSyncApi.setSubsystemUploaders({ systemId: saved.systemId, subsystemId: saved.id, userIds: Array.from(subsystemUploaderIds) });
      setMessage('二级系统及负责人已保存');
      await refresh();
    } catch (error) {
      setMessage(displayError(error), true);
    }
  };

  const deleteSubsystemConfig = async (row: any) => {
    if (!window.confirm(`确认删除二级系统 ${row.code}（${row.name}）？已有模型号、上传记录或模型号管理数据时不允许删除。`)) return;
    try {
      await modelSyncApi.deleteSubsystem(row.id);
      if (subsystem.systemId === row.systemId && subsystem.code === row.code) {
        setSubsystem({ id: '', systemId: row.systemId, name: '', code: '' });
        setSubsystemUploaderIds(new Set());
      }
      setMessage(`二级系统 ${row.code} 已删除`);
      await refresh();
    } catch (error) {
      setMessage(displayError(error), true);
    }
  };

  const toggleProjectActive = async (row: any) => {
    if (!canToggleProjectActive) {
      setMessage('只有超级管理员可以启用或停用项目', true);
      return;
    }
    try {
      const nextActive = row.isActive === false;
      await modelSyncApi.setProjectActive(row.id, nextActive);
      setMessage(`项目已${nextActive ? '启用' : '停用'}`);
      await refresh();
    } catch (error) {
      setMessage(displayError(error), true);
    }
  };

  const deleteProjectConfig = async (row: any) => {
    const ok = window.confirm(`确认删除项目 ${row.code}（${row.name}）？删除后该项目下的系统、子系统和项目成员配置也会同步删除。已有模型号的项目不允许删除。`);
    if (!ok) return;
    try {
      await modelSyncApi.deleteProject(row.id);
      if (selectedProjectId === row.id) {
        setSelectedProjectId('');
        setProject({ name: '', code: '', allowedExtensions: '.prt', isActive: true });
      }
      setMessage(`项目 ${row.code} 已删除`);
      await refresh();
    } catch (error) {
      setMessage(displayError(error), true);
    }
  };

  const downloadWorkbook = (workbook: XLSX.WorkBook, filename: string) => {
    XLSX.writeFile(workbook, filename);
  };

  const createBatchWorkbook = (rows?: any[][]) => {
    const headers = ['项目名称', '项目代号', '系统名称', '系统代号(2位大写字母)', '子系统名称', '子系统代号(3或4位大写字母或数字组合)', '一级系统负责人', '二级系统负责人'];
    const sampleRows = rows && rows.length ? rows : [
      ['示例项目', 'PRJ001', '设计系统', 'DV', '结构子系统', '001', '张三、李四', '王五'],
      ['示例项目', 'PRJ001', '电气系统', 'DQ', '控制子系统', 'ABCD', '张三', '赵六、钱七'],
      ['新项目', 'NEW01', '机械系统', 'JX', '传动子系统', '002', '李四', '王五'],
    ];
    const wb = XLSX.utils.book_new();
    const configSheet = XLSX.utils.aoa_to_sheet([headers, ...sampleRows]);
    configSheet['!cols'] = [{ wch: 18 }, { wch: 12 }, { wch: 18 }, { wch: 22 }, { wch: 18 }, { wch: 26 }, { wch: 28 }, { wch: 28 }];
    XLSX.utils.book_append_sheet(wb, configSheet, '批量配置');
    const instructions = [
      ['填写说明'],
      [''],
      ['1. 项目配置：'],
      ['   - 项目名称：项目的显示名称（必填）'],
      ['   - 项目代号：项目唯一标识，只能包含大写字母和数字（必填）'],
      ['   - 注：项目默认启用，文件类型默认支持NX（.prt）'],
      [''],
      ['2. 系统配置：'],
      ['   - 系统名称：系统的显示名称（必填）'],
      ['   - 系统代号：必须是2位大写字母，例如 DV、SY（必填）'],
      ['   - 注：系统默认启用，必须关联到已存在的项目'],
      [''],
      ['3. 子系统配置：'],
      ['   - 子系统名称：子系统的显示名称（必填）'],
      ['   - 子系统代号：必须是3或4位大写字母或数字组合，例如 A01、ABC、001、ABCD、A01B（必填）'],
      ['   - 一级系统负责人：负责系统级（000）模型上传，可填写多人'],
      ['   - 二级系统负责人：负责对应二级系统模型上传，可填写多人'],
      ['   - 负责人填写企业用户姓名或邮箱，多人使用顿号、逗号或分号分隔'],
      ['   - 导入负责人会自动把该用户加入对应项目成员；同名用户请使用邮箱区分'],
      [''],
      ['填写规则：'],
      ['   - 同一行可以同时填写项目、系统、子系统配置'],
      ['   - 如果只填写项目，系统和子系统列留空即可'],
      ['   - 如果只填写系统，子系统列留空即可，但必须填写对应的项目代号'],
      ['   - 如果填写子系统，必须同时填写对应的项目代号和系统代号'],
      ['   - 项目代号、系统代号、子系统代号在同一层级内必须唯一'],
      ['   - 删除示例数据后填写实际配置'],
    ];
    const instructionSheet = XLSX.utils.aoa_to_sheet(instructions);
    instructionSheet['!cols'] = [{ wch: 72 }];
    XLSX.utils.book_append_sheet(wb, instructionSheet, '填写说明');
    return wb;
  };

  const downloadTemplate = () => {
    const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
    downloadWorkbook(createBatchWorkbook(), `批量配置模板_${stamp}.xlsx`);
    setMessage('批量导入模板已下载');
  };

  const projectConfigRows = (projectId: string, projectRow: any) => {
    const rows: any[][] = [];
    const usersById = new Map(asArray<any>(data?.users).map((user) => [user.id, user.displayName || user.email || user.id]));
    const uploaderNames = (systemId: string, subsystemId?: string | null) => asArray<any>(data?.subsystemUploaders)
      .filter((item) => item.scopeKey === uploaderScopeKey(systemId, subsystemId))
      .map((item) => usersById.get(item.userId) || item.userId)
      .join('、');
    asArray<any>(data?.systems).filter((s) => s.projectId === projectId).forEach((sys) => {
      const subs = asArray<any>(data?.subsystems).filter((sub) => sub.systemId === sys.id);
      const systemUploaders = uploaderNames(sys.id, null);
      if (!subs.length) rows.push([projectRow.name, projectRow.code, sys.name, sys.code, '', '', systemUploaders, '']);
      subs.forEach((sub) => rows.push([
        projectRow.name,
        projectRow.code,
        sys.name,
        sys.code,
        sub.name,
        sub.code,
        systemUploaders,
        uploaderNames(sys.id, sub.id),
      ]));
    });
    if (!rows.length) rows.push([projectRow.name, projectRow.code, '', '', '', '', '', '']);
    return rows;
  };

  const createProjectConfigWorkbook = (projectRow: any) => {
    const workbook = createBatchWorkbook(projectConfigRows(projectRow.id, projectRow));
    const usersById = new Map(asArray<any>(data?.users).map((user) => [user.id, user.displayName]));
    const uploaderRows: any[][] = [['项目', '项目代号', '一级系统', '系统代号', '权限层级', '范围代号', '上传负责人']];
    asArray<any>(data?.systems).filter((system) => system.projectId === projectRow.id).forEach((system) => {
      const scopes = [
        { id: null, name: '一级系统（系统级）', code: '000' },
        ...asArray<any>(data?.subsystems).filter((subsystem) => subsystem.systemId === system.id),
      ];
      scopes.forEach((scope: any) => {
        const scopeKey = uploaderScopeKey(system.id, scope.id);
        const uploaderNames = asArray<any>(data?.subsystemUploaders)
          .filter((item) => item.scopeKey === scopeKey)
          .map((item) => usersById.get(item.userId) || item.userId)
          .join('、');
        uploaderRows.push([projectRow.name, projectRow.code, system.name, system.code, scope.name, scope.code, uploaderNames]);
      });
    });
    const uploaderSheet = XLSX.utils.aoa_to_sheet(uploaderRows);
    uploaderSheet['!cols'] = [{ wch: 18 }, { wch: 12 }, { wch: 18 }, { wch: 12 }, { wch: 20 }, { wch: 14 }, { wch: 36 }];
    XLSX.utils.book_append_sheet(workbook, uploaderSheet, '上传负责人');
    return workbook;
  };

  const projectConfigFileName = (projectRow: any, withStamp: boolean) => {
    const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
    return withStamp ? `项目配置_${projectRow.code}_${stamp}.xlsx` : `项目配置_${projectRow.code}.xlsx`;
  };

  const openProjectExportDialog = (mode: 'download' | 'nx') => {
    const projects = asArray<any>(data?.projects);
    if (!projects.length) {
      setMessage('暂无可导出的项目配置', true);
      return;
    }
    const initialId = selectedProjectId || projects[0]?.id;
    setProjectExportIds(initialId ? [initialId] : []);
    setProjectExportDialog(mode);
  };

  const toggleProjectExportId = (projectId: string, checked: boolean) => {
    const next = new Set(projectExportIds);
    if (checked) next.add(projectId);
    else next.delete(projectId);
    setProjectExportIds(Array.from(next));
  };

  const selectedExportProjects = () => asArray<any>(data?.projects).filter((projectRow) => projectExportIds.includes(projectRow.id));

  const downloadProjectConfigFiles = () => {
    const projects = selectedExportProjects();
    if (!projects.length) {
      setMessage('请选择需要下载的项目配置', true);
      return;
    }
    projects.forEach((projectRow) => {
      downloadWorkbook(createProjectConfigWorkbook(projectRow), projectConfigFileName(projectRow, true));
    });
    setProjectExportDialog(null);
    setMessage(`已下载 ${projects.length} 个项目配置文件`);
  };

  const workbookBase64 = (workbook: XLSX.WorkBook) => {
    const buffer = XLSX.write(workbook, { bookType: 'xlsx', type: 'array' }) as ArrayBuffer;
    const bytes = new Uint8Array(buffer);
    let binary = '';
    for (let index = 0; index < bytes.length; index += 0x8000) {
      binary += String.fromCharCode(...bytes.slice(index, index + 0x8000));
    }
    return window.btoa(binary);
  };

  const resolveAppUrl = (rawUrl: string) => {
    const appBase = window.location.pathname.match(/^\/app\/[^/]+/)?.[0] || '';
    return rawUrl.startsWith('/api/') && appBase ? `${appBase}${rawUrl}` : rawUrl;
  };

  const agentDownloadMessage = (prefix: string, url: string) => (
    <span>
      {prefix}
      <a href={url} target="_blank" rel="noreferrer">下载最新版 Agent</a>
    </span>
  );

  const openAgentProtocol = (url: string) => {
    const link = document.createElement('a');
    link.href = url;
    link.rel = 'noreferrer';
    document.body.appendChild(link);
    link.click();
    link.remove();
  };

  const localAgentRequest = async (path: string, init?: RequestInit) => {
    const response = await fetch(`http://127.0.0.1:39645${path}`, {
      ...init,
      headers: {
        'content-type': 'application/json',
        ...(init?.headers || {}),
      },
    });
    const json = await response.json().catch(() => ({}));
    if (!response.ok || json?.ok === false) {
      throw new Error(json?.error || `本机 Agent 请求失败：HTTP ${response.status}`);
    }
    return json;
  };

  const getLocalAgentStatus = async () => localAgentRequest('/status');

  const exportProjectConfigToNx = async () => {
    const projects = selectedExportProjects();
    const targetPath = projectExportPath.trim();
    if (!projects.length) {
      setMessage('请选择需要导入 NX 的项目配置', true);
      return;
    }
    if (!targetPath) {
      setMessage('请填写导出地址', true);
      return;
    }
    try {
      setProjectExporting(true);
      let localStatus: any = null;
      try {
        localStatus = await getLocalAgentStatus();
      } catch {
        const status = await modelSyncApi.agentStatus();
        setMessage(agentDownloadMessage('未检测到可通信的本机 Agent。请下载并部署最新版 Agent，部署成功后保持后台运行再重试：', resolveAppUrl(status.downloadUrl || '')), true);
        return;
      }
      if (!asArray<string>(localStatus.capabilities).includes('project_config_export')) {
        const status = await modelSyncApi.agentStatus();
        setMessage(agentDownloadMessage('当前本机 Agent 版本不支持导入项目配置至 NX。请下载并重新部署最新版 Agent：', resolveAppUrl(status.downloadUrl || '')), true);
        return;
      }
      const files = projects.map((projectRow) => ({
        fileName: projectConfigFileName(projectRow, false),
        contentBase64: workbookBase64(createProjectConfigWorkbook(projectRow)),
      }));
      const result = await localAgentRequest('/project-config-export', {
        method: 'POST',
        body: JSON.stringify({ targetPath, files }),
      });
      setProjectExportDialog(null);
      setMessage(`已导入 ${result.count || files.length} 个项目配置文件至 NX 目录。`);
    } catch (error) {
      setMessage(displayError(error), true);
    } finally {
      setProjectExporting(false);
    }
  };

  const downloadProjectConfig = () => {
    const projectId = selectedProjectId || asArray<any>(data?.projects)[0]?.id;
    const projectRow = asArray<any>(data?.projects).find((p) => p.id === projectId);
    if (!projectRow) {
      setMessage('请先选择要下载的项目', true);
      return;
    }
    openProjectExportDialog('download');
  };

  const parseBatchWorkbook = async (file: File) => {
    const buffer = await file.arrayBuffer();
    const workbook = XLSX.read(buffer, { type: 'array' });
    const sheet = workbook.Sheets['批量配置'] || workbook.Sheets[workbook.SheetNames[0]];
    const rows = XLSX.utils.sheet_to_json<any[]>(sheet, { header: 1, defval: '' }).slice(1);
    return parseProjectConfigRows(rows);
  };

  const resolveImportUploaderIds = (names: string[] | undefined, row: number, label: string) => {
    if (!names?.length) return undefined;
    const users = asArray<any>(data?.users).filter((user) => user.enabled !== false);
    return names.map((name) => {
      const normalized = name.toLocaleLowerCase();
      const matches = users.filter((user) => [user.displayName, user.email]
        .some((value) => String(value || '').trim().toLocaleLowerCase() === normalized));
      if (!matches.length) throw new Error(`第${row}行：${label}“${name}”不是已启用的应用用户，请先在用户管理中添加`);
      if (matches.length > 1) throw new Error(`第${row}行：${label}“${name}”对应多个用户，请改用企业邮箱填写`);
      return matches[0].id as string;
    });
  };

  const executeBatchImport = async (parsed: ParsedProjectConfig, opts?: { onSuccess?: (msg: string) => void }) => {
    const systemUploaderIds = new Map<string, string[]>();
    const subsystemUploaderIds = new Map<string, string[]>();
    parsed.systems.forEach((item) => {
      const ids = resolveImportUploaderIds(item.uploaderNames, item.row, '一级系统负责人');
      if (ids) systemUploaderIds.set(`${item.projectCode}-${item.code}`, ids);
    });
    parsed.subsystems.forEach((item) => {
      const ids = resolveImportUploaderIds(item.uploaderNames, item.row, '二级系统负责人');
      if (ids) subsystemUploaderIds.set(`${item.projectCode}-${item.systemCode}-${item.code}`, ids);
    });
    const uploaderScopeCount = systemUploaderIds.size + subsystemUploaderIds.size;
    const confirmed = window.confirm(`解析成功。\n项目配置：${parsed.projects.length} 项\n系统配置：${parsed.systems.length} 项\n子系统配置：${parsed.subsystems.length} 项\n负责人配置：${uploaderScopeCount} 项\n\n是否继续导入？`);
    if (!confirmed) return;

    const existingProjects = new Map(asArray<any>(data?.projects).map((p) => [p.code, p]));
    const projectNameConflicts = parsed.projects
      .map((item) => ({ item, existing: existingProjects.get(item.code) }))
      .filter(({ item, existing }) => existing && String(existing.name || '') !== String(item.name || ''));
    const confirmedProjectNameChanges = new Set<string>();
    if (projectNameConflicts.length) {
      const text = projectNameConflicts
        .slice(0, 8)
        .map(({ item, existing }) => `项目代号 ${item.code} 已被项目「${existing.name}」占用，导入名称为「${item.name}」`)
        .join('\n');
      const ok = window.confirm(`${text}${projectNameConflicts.length > 8 ? `\n还有 ${projectNameConflicts.length - 8} 项冲突` : ''}\n\n请确认是否按导入内容更改项目名称？如是新建项目，需更换项目代号。`);
      if (!ok) {
        setMessage('批量导入已取消：存在项目代号占用且项目名称不一致，请更换项目代号或确认更改现有项目名称。', true);
        return;
      }
      projectNameConflicts.forEach(({ item }) => confirmedProjectNameChanges.add(item.code));
    }
    const projectMap = new Map<string, string>();
    let projectsAdded = 0;
    let projectsUpdated = 0;
    for (const item of parsed.projects) {
      const existed = existingProjects.get(item.code);
      const saved: any = await modelSyncApi.saveProject({
        name: item.name,
        code: item.code,
        allowedExtensions: item.allowedExtensions,
        confirmNameChange: confirmedProjectNameChanges.has(item.code),
      });
      projectMap.set(item.code, saved.id);
      if (existed) projectsUpdated += 1;
      else projectsAdded += 1;
    }

    const systemMap = new Map<string, string>();
    let systemsAdded = 0;
    let systemsUpdated = 0;
    const existingSystems = new Map(asArray<any>(data?.systems).map((s) => [`${s.projectId}-${s.code}`, s]));
    for (const item of parsed.systems) {
      const projectId = projectMap.get(item.projectCode) || existingProjects.get(item.projectCode)?.id;
      if (!projectId) throw new Error(`系统配置导入失败（第${item.row}行）：项目代号 ${item.projectCode} 不存在`);
      const existed = existingSystems.get(`${projectId}-${item.code}`);
      const saved: any = await modelSyncApi.saveSystem({ projectId, name: item.name, code: item.code });
      systemMap.set(`${item.projectCode}-${item.code}`, saved.id);
      const uploaderIds = systemUploaderIds.get(`${item.projectCode}-${item.code}`);
      if (uploaderIds) await modelSyncApi.setSubsystemUploaders({ systemId: saved.id, subsystemId: '__system__', userIds: uploaderIds });
      if (existed) systemsUpdated += 1;
      else systemsAdded += 1;
    }

    let subsystemsAdded = 0;
    let subsystemsUpdated = 0;
    const existingSubs = new Map(asArray<any>(data?.subsystems).map((s) => [`${s.systemId}-${s.code}`, s]));
    const existingSubsByName = new Map<string, any[]>();
    asArray<any>(data?.subsystems).forEach((row) => {
      const nameKey = `${row.systemId}-${String(row.name || '').trim()}`;
      const matches = existingSubsByName.get(nameKey) || [];
      matches.push(row);
      existingSubsByName.set(nameKey, matches);
    });
    for (const item of parsed.subsystems) {
      const systemId = systemMap.get(`${item.projectCode}-${item.systemCode}`);
      if (!systemId) throw new Error(`子系统配置导入失败（第${item.row}行）：系统代号 ${item.projectCode}-${item.systemCode} 不存在`);
      const existedByCode = existingSubs.get(`${systemId}-${item.code}`);
      const nameMatches = existingSubsByName.get(`${systemId}-${String(item.name || '').trim()}`) || [];
      if (!existedByCode && nameMatches.length > 1) {
        throw new Error(`子系统配置导入失败（第${item.row}行）：名称「${item.name}」在当前系统下对应多个历史代号，请先清理重复配置后再导入`);
      }
      const existed = existedByCode || nameMatches[0];
      const saved: any = await modelSyncApi.saveSubsystem({ id: existed?.id, systemId, name: item.name, code: item.code });
      const uploaderIds = subsystemUploaderIds.get(`${item.projectCode}-${item.systemCode}-${item.code}`);
      if (uploaderIds) await modelSyncApi.setSubsystemUploaders({ systemId, subsystemId: saved.id, userIds: uploaderIds });
      if (existed) subsystemsUpdated += 1;
      else subsystemsAdded += 1;
    }
    const msg = `导入完成：项目新增 ${projectsAdded}/更新 ${projectsUpdated}，系统新增 ${systemsAdded}/更新 ${systemsUpdated}，子系统新增 ${subsystemsAdded}/更新 ${subsystemsUpdated}，负责人配置 ${uploaderScopeCount} 项`;
    if (opts?.onSuccess) {
      opts.onSuccess(msg);
    } else {
      setMessage(msg);
    }
    await refresh();
  };

  const importBatchConfig = async (file: File | null) => {
    if (!file) return;
    try {
      const parsed = await parseBatchWorkbook(file);
      if (parsed.errors.length) {
        setMessage(`解析失败：${parsed.errors.slice(0, 5).join('；')}${parsed.errors.length > 5 ? `；还有 ${parsed.errors.length - 5} 个错误` : ''}`, true);
        return;
      }
      await executeBatchImport(parsed);
    } catch (error) {
      setMessage(displayError(error), true);
    }
  };

  const parsePastedText = (text: string) => {
    const lines = text.split(/\r?\n/).filter((line) => line.trim());
    const rows = lines.slice(1).map((line) => line.split('\t'));
    return parseProjectConfigRows(rows);
  };

  const importFromPaste = async () => {
    try {
      const parsed = parsePastedText(pastedText);
      if (parsed.errors.length) {
        setPasteStatus('error');
        setPasteMessage(`解析失败：${parsed.errors.slice(0, 5).join('；')}${parsed.errors.length > 5 ? `；还有 ${parsed.errors.length - 5} 个错误` : ''}`);
        return;
      }
      if (!parsed.projects.length && !parsed.systems.length && !parsed.subsystems.length) {
        setPasteStatus('error');
        setPasteMessage('未识别到有效配置，请确认已从 Excel 复制了数据（含标题行在内的完整8列）');
        return;
      }
      setPasteStatus('loading');
      await executeBatchImport(parsed, {
        onSuccess: (msg: string) => {
          setPasteStatus('success');
          setPasteMessage(msg);
        },
      });
    } catch (error) {
      setPasteStatus('error');
      setPasteMessage(displayError(error));
    }
  };

  const closePasteDialog = () => {
    setPasteOpen(false);
    setPastedText('');
    setPasteStatus('idle');
    setPasteMessage('');
  };

  const projectMemberCandidates = asArray<any>(data?.users).filter((u) => u.enabled !== false && u.role !== 'Superadmin');
  const filteredSystems = asArray<any>(data?.systems).filter((item) => Boolean(system.projectId) && item.projectId === system.projectId);
  const subsystemSystems = asArray<any>(data?.systems).filter((item) => Boolean(subsystemProjectId) && item.projectId === subsystemProjectId);
  const filteredSubsystems = filterSubsystemsBySystem(asArray<any>(data?.subsystems), subsystem.systemId);
  const uploaderCandidates = enabledUploaderCandidates(asArray<any>(data?.users));
  const toggleProjectMember = (projectId: string, userId: string, checked: boolean) => {
    setMemberDrafts((prev) => {
      const next = { ...prev };
      const set = new Set(next[projectId] || []);
      if (checked) set.add(userId);
      else set.delete(userId);
      next[projectId] = set;
      return next;
    });
  };

  const saveProjectMembers = async (projectId: string) => {
    try {
      await modelSyncApi.setProjectMembers(projectId, Array.from(memberDrafts[projectId] || []));
      setMessage('项目成员已保存');
      await refresh();
    } catch (error) {
      setMessage(displayError(error), true);
    }
  };

  return (
    <section className="ms-panel ms-config-panel">
      <div className="ms-config-top">
        <div>
          <h3>项目配置</h3>
          <p>维护项目、系统、子系统与成员配置</p>
        </div>
        <div className="ms-config-actions">
          <button className="ms-secondary ms-icon-button" onClick={downloadTemplate}><Download size={16} />下载批量导入模板</button>
          <label className="ms-secondary ms-icon-button ms-file-action">
            <Upload size={16} />批量导入
            <input type="file" accept=".xlsx,.xls" onChange={(e) => importBatchConfig(e.target.files?.[0] || null)} />
          </label>
          <button className="ms-secondary ms-icon-button" onClick={() => setPasteOpen(true)}><ClipboardPaste size={16} />批量粘贴导入</button>
          <button className="ms-secondary ms-icon-button" onClick={() => openProjectExportDialog('nx')}><Upload size={16} />导入项目配置至NX</button>
          <button className="ms-secondary ms-icon-button" onClick={downloadProjectConfig}><Download size={16} />下载项目配置</button>
        </div>
      </div>
      <div className="ms-config-tabs">
        {[
          ['projects', '项目配置'],
          ['systems', '系统配置'],
          ['subsystems', '子系统配置'],
          ['members', '项目成员'],
        ].map(([id, label]) => (
          <button key={id} className={activeTab === id ? 'active' : ''} onClick={() => setActiveTab(id as any)}>{label}</button>
        ))}
      </div>

      {activeTab === 'projects' && (
        <div className="ms-config-section">
          <div className="ms-config-summary"><span>共 {asArray<any>(data?.projects).length} 个项目</span><button className="ms-primary ms-icon-button" onClick={() => { setSelectedProjectId(''); setProject({ name: '', code: '', allowedExtensions: '.prt', isActive: true }); }}><Plus size={16} />新增项目</button></div>
          <div className="ms-inline-form">
            <label>项目名称<input value={project.name} onChange={(e) => setProject({ ...project, name: e.target.value })} placeholder="如 HH70" /></label>
            <label>项目代号<input value={project.code} onChange={(e) => setProject({ ...project, code: e.target.value.toUpperCase() })} placeholder="两位大写字母，如 HA" /></label>
            <label>允许上传文件类型<ExtensionsDropdown value={project.allowedExtensions} onChange={(v) => setProject({ ...project, allowedExtensions: v })} /></label>
            <button className="ms-primary" onClick={saveProjectConfig}>保存项目</button>
          </div>
          <ConfigProjectTable rows={asArray(data?.projects)} canToggleActive={canToggleProjectActive} onSelect={(row) => { setProject({ name: row.name, code: row.code, allowedExtensions: safeExtText(row.allowedExtensionsJson), isActive: row.isActive !== false }); setSelectedProjectId(row.id); }} onToggleActive={toggleProjectActive} onDelete={deleteProjectConfig} />
        </div>
      )}

      {activeTab === 'systems' && (
        <div className="ms-config-section">
          <div className="ms-config-summary"><span>共 {filteredSystems.length} 个系统</span></div>
          <div className="ms-inline-form ms-inline-form-system-owners">
            <label>所属项目
            <select value={system.projectId} onChange={(e) => { setSystem({ projectId: e.target.value, name: '', code: '' }); setSystemUploaderIds(new Set()); }}>
              <option value="">选择项目</option>
              {asArray<any>(data?.projects).map((p) => <option key={p.id} value={p.id}>{p.code}（{p.name}）</option>)}
            </select></label>
            <label>系统名称<input value={system.name} onChange={(e) => setSystem({ ...system, name: e.target.value })} placeholder="如 主机" /></label>
            <label>系统代号<input value={system.code} onChange={(e) => setSystem({ ...system, code: e.target.value.toUpperCase() })} placeholder="两位大写字母，如 HM" /></label>
            <label>一级系统负责人
              <UploaderOptions candidates={uploaderCandidates} selected={systemUploaderIds} onToggle={(userId, checked) => toggleFormUploader(setSystemUploaderIds, userId, checked)} />
            </label>
            <button className="ms-primary" onClick={saveSystemConfig}>保存系统</button>
          </div>
          <ConfigSystemTable
            rows={filteredSystems}
            projects={asArray(data?.projects)}
            uploaderDrafts={uploaderDrafts}
            uploaderCandidates={uploaderCandidates}
            onSelect={(row) => { setSystem({ projectId: row.projectId, name: row.name, code: row.code }); setSystemUploaderIds(new Set(uploaderDrafts[uploaderScopeKey(row.id, null)] || [])); }}
          />
        </div>
      )}

      {activeTab === 'subsystems' && (
        <div className="ms-config-section">
          <div className="ms-config-summary"><span>共 {filteredSubsystems.length} 个子系统</span></div>
          <div className="ms-inline-form ms-inline-form-subsystem-owners">
            <label>所属项目
            <select value={subsystemProjectId} onChange={(e) => { setSubsystemProjectId(e.target.value); setSubsystem({ id: '', systemId: '', name: '', code: '' }); setSubsystemUploaderIds(new Set()); }}>
              <option value="">选择项目</option>
              {asArray<any>(data?.projects).map((project) => <option key={project.id} value={project.id}>{project.code}（{project.name}）</option>)}
            </select></label>
            <label>所属系统
            <select value={subsystem.systemId} onChange={(e) => { setSubsystem({ id: '', systemId: e.target.value, name: '', code: '' }); setSubsystemUploaderIds(new Set()); }}>
              <option value="">选择系统</option>
              {subsystemSystems.map((s) => <option key={s.id} value={s.id}>{s.code}（{s.name}）</option>)}
            </select></label>
            <label>子系统名称<input value={subsystem.name} onChange={(e) => setSubsystem({ ...subsystem, name: e.target.value })} placeholder="如 示例子系统" /></label>
                <label>子系统代号<input value={subsystem.code} maxLength={4} onChange={(e) => setSubsystem({ ...subsystem, code: e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4) })} placeholder="如 A01 或 ABCD" /></label>
            <label>二级系统负责人
              <UploaderOptions candidates={uploaderCandidates} selected={subsystemUploaderIds} onToggle={(userId, checked) => toggleFormUploader(setSubsystemUploaderIds, userId, checked)} />
            </label>
            <button className="ms-primary" onClick={saveSubsystemConfig}>保存子系统</button>
          </div>
          <ConfigSubsystemTable
            rows={filteredSubsystems}
            systems={asArray(data?.systems)}
            uploaderDrafts={uploaderDrafts}
            uploaderCandidates={uploaderCandidates}
            onDelete={deleteSubsystemConfig}
            onSelect={(row) => { const selectedSystem = asArray<any>(data?.systems).find((item) => item.id === row.systemId); setSubsystemProjectId(selectedSystem?.projectId || ''); setSubsystem({ id: row.id, systemId: row.systemId, name: row.name, code: row.code }); setSubsystemUploaderIds(new Set(uploaderDrafts[uploaderScopeKey(row.systemId, row.id)] || [])); }}
          />
        </div>
      )}

      {activeTab === 'members' && (
        <div className="ms-config-section">
          <ProjectMembersEditor projects={asArray(data?.projects)} users={projectMemberCandidates} memberDrafts={memberDrafts} selectedProjectId={selectedProjectId} setSelectedProjectId={setSelectedProjectId} toggleProjectMember={toggleProjectMember} saveProjectMembers={saveProjectMembers} />
        </div>
      )}

      {projectExportDialog && (
        <div className="ms-precheck-dialog" role="dialog" aria-modal="true">
          <div className="ms-precheck-card ms-project-export-dialog">
            <div className="ms-result-head">
              <h3>{projectExportDialog === 'nx' ? '导入项目配置至 NX' : '下载项目配置'}</h3>
            </div>
            <p className="ms-dialog-note">
              请选择需要导出的项目配置，允许多选。每个项目会单独生成一个 Excel 文件，不会合并。
            </p>
            {projectExportDialog === 'nx' && (
              <label className="ms-project-export-path">
                导出地址
                <input
                  value={projectExportPath}
                  onChange={(event) => setProjectExportPath(event.target.value)}
                  placeholder="请输入 NX 项目配置目录"
                  disabled={projectExporting}
                />
              </label>
            )}
            <div className="ms-project-export-list">
              {asArray<any>(data?.projects).map((projectRow) => (
                <label key={projectRow.id} className="ms-project-export-item">
                  <input
                    type="checkbox"
                    checked={projectExportIds.includes(projectRow.id)}
                    disabled={projectExporting}
                    onChange={(event) => toggleProjectExportId(projectRow.id, event.target.checked)}
                  />
                  <span>{projectRow.name}</span>
                  <b>{projectRow.code}</b>
                </label>
              ))}
              {!asArray<any>(data?.projects).length && (
                <div className="ms-empty-inline">暂无可导出的项目配置</div>
              )}
            </div>
            <div className="ms-actions">
              <button
                className="ms-secondary"
                style={{ minWidth: '100px' }}
                disabled={projectExporting}
                onClick={() => setProjectExportDialog(null)}
              >
                取消
              </button>
              <button
                className="ms-primary"
                disabled={!projectExportIds.length || projectExporting}
                onClick={projectExportDialog === 'nx' ? exportProjectConfigToNx : downloadProjectConfigFiles}
              >
                {projectExporting ? '处理中...' : projectExportDialog === 'nx' ? '导入至 NX' : '下载'}
              </button>
            </div>
          </div>
        </div>
      )}

      {pasteOpen && (
        <div className="ms-precheck-dialog" role="dialog" aria-modal="true">
          <div className="ms-precheck-card" style={{ width: 'min(720px, 100%)' }}>
            <div className="ms-result-head">
              <h3>粘贴批量配置数据</h3>
            </div>
            {pasteStatus === 'error' && (
              <div style={{ color: '#991b1b', background: '#fef2f2', padding: '10px 14px', borderRadius: '6px', fontSize: '13px', whiteSpace: 'pre-wrap', border: '1px solid #fecaca' }}>
                {pasteMessage}
              </div>
            )}
            {pasteStatus === 'loading' && (
              <div style={{ display: 'flex', alignItems: 'center', gap: '10px', color: '#1d4ed8', background: '#eff6ff', padding: '10px 14px', borderRadius: '6px', fontSize: '13px', border: '1px solid #bfdbfe' }}>
                <span style={{ display: 'inline-block', width: '16px', height: '16px', border: '2px solid #bfdbfe', borderTopColor: '#1d4ed8', borderRadius: '50%', animation: 'spin 0.6s linear infinite' }} />
                正在导入配置数据，请稍候…
              </div>
            )}
            {pasteStatus === 'success' ? (
              <>
                <div style={{ color: '#166534', background: '#f0fdf4', padding: '10px 14px', borderRadius: '6px', fontSize: '13px', border: '1px solid #bbf7d0' }}>
                  {pasteMessage}
                </div>
                <div className="ms-actions">
                  <button className="ms-primary" onClick={closePasteDialog}>关闭</button>
                </div>
              </>
            ) : (
              <>
                <p style={{ color: '#64748b', fontSize: '13px', margin: 0 }}>
                  在 Excel / WPS 中选中数据区域（含标题行及一级、二级系统负责人列），Ctrl+C 复制，然后在下方文本框中 Ctrl+V 粘贴。
                </p>
                <textarea
                  value={pastedText}
                  onChange={(e) => setPastedText(e.target.value)}
                  placeholder={`从 Excel 复制数据后在此粘贴（含标题行）\n\n示例：\n项目名称\t项目代号\t系统名称\t系统代号\t子系统名称\t子系统代号\t一级系统负责人\t二级系统负责人\nHH170\tHB\t建筑与配套\tSI\t辐射防护\tRAD\t张三\t李四、王五`}
                  rows={14}
                  disabled={pasteStatus === 'loading'}
                  style={{ width: '100%', fontFamily: 'monospace', fontSize: '12px', padding: '10px', border: pasteStatus === 'error' ? '1px solid #fca5a5' : '1px solid #cbd5e1', borderRadius: '6px', resize: 'vertical' }}
                />
                <div className="ms-actions">
                  <button className="ms-secondary" style={{ minWidth: '100px' }} disabled={pasteStatus === 'loading'} onClick={closePasteDialog}>取消</button>
                  <button className="ms-primary" disabled={!pastedText.trim() || pasteStatus === 'loading'} onClick={importFromPaste}>
                    {pasteStatus === 'loading' ? '导入中…' : '确认导入'}
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      )}

    </section>
  );
}

function safeExtText(value: unknown) {
  try {
    const parsed = typeof value === 'string' ? JSON.parse(value) : value;
    if (Array.isArray(parsed)) return parsed.join(',');
  } catch {
    /* keep fallback */
  }
  return '.prt';
}

function ConfigProjectTable({
  rows,
  canToggleActive,
  onSelect,
  onToggleActive,
  onDelete,
}: {
  rows: any[];
  canToggleActive: boolean;
  onSelect: (row: any) => void;
  onToggleActive: (row: any) => void;
  onDelete: (row: any) => void;
}) {
  const [visibleLimit, setVisibleLimit] = useState(100);
  useEffect(() => setVisibleLimit(100), [rows]);
  return (
    <>
      <div className="ms-table-wrap ms-table-rows-20">
        <table className="ms-table ms-config-table">
        <thead><tr><th>名称</th><th>代号</th><th>允许后缀</th><th>是否启用</th><th>操作</th></tr></thead>
        <tbody>
          {rows.slice(0, visibleLimit).map((row) => (
            <tr key={row.id}>
              <td>{row.name}</td>
              <td>{row.code}</td>
              <td><span className="ms-pill">{safeExtText(row.allowedExtensionsJson)}</span></td>
              <td>
                <label className="ms-project-active-check" title={canToggleActive ? (row.isActive === false ? '启用项目' : '停用项目') : '只有超级管理员可以启停项目'}>
                  <input type="checkbox" checked={row.isActive !== false} disabled={!canToggleActive} onChange={() => onToggleActive(row)} />
                </label>
              </td>
              <td>
                <div className="ms-row-actions">
                  <button className="ms-row-action" onClick={() => onSelect(row)} title="编辑"><Pencil size={16} /></button>
                  <button className="ms-row-action danger" onClick={() => onDelete(row)} title="删除"><Trash2 size={16} /></button>
                </div>
              </td>
            </tr>
          ))}
        </tbody>
        </table>
      </div>
      {rows.length > visibleLimit && <TableMoreButton onClick={() => setVisibleLimit((value) => value + 100)} />}
    </>
  );
}

function UploaderOptions({ candidates, selected, onToggle }: {
  candidates: any[];
  selected?: Set<string>;
  onToggle: (userId: string, checked: boolean) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const selectedCandidates = candidates.filter((candidate) => selected?.has(candidate.id));
  const selectedNames = selectedCandidates.map((candidate) => candidate.displayName || candidate.email || candidate.id);
  const summary = !selectedNames.length
    ? '请选择负责人'
    : selectedNames.length <= 2
      ? selectedNames.join('、')
      : `${selectedNames.slice(0, 2).join('、')} 等 ${selectedNames.length} 人`;
  const normalizedQuery = query.trim().toLocaleLowerCase();
  const filteredCandidates = candidates.filter((candidate) => !normalizedQuery || [candidate.displayName, candidate.email]
    .some((value) => String(value || '').toLocaleLowerCase().includes(normalizedQuery)));

  return (
    <Popover.Root open={open} onOpenChange={(nextOpen) => { setOpen(nextOpen); if (!nextOpen) setQuery(''); }}>
      <Popover.Trigger asChild>
        <button type="button" className="ms-uploader-trigger" aria-label="选择负责人">
          <span className={selectedNames.length ? '' : 'placeholder'}>{summary}</span>
          <ChevronDown size={16} aria-hidden="true" />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content className="ms-uploader-popover" align="start" sideOffset={6} collisionPadding={12}>
          <div className="ms-uploader-search">
            <Search size={16} aria-hidden="true" />
            <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="搜索姓名或邮箱" autoFocus />
            {query && <button type="button" onClick={() => setQuery('')} title="清除搜索"><X size={15} /></button>}
          </div>
          <div className="ms-uploader-list">
            {filteredCandidates.map((candidate) => (
              <label key={candidate.id} className={selected?.has(candidate.id) ? 'selected' : ''}>
                <input
                  type="checkbox"
                  checked={Boolean(selected?.has(candidate.id))}
                  onChange={(event) => onToggle(candidate.id, event.target.checked)}
                />
                <span>{candidate.displayName || candidate.email || candidate.id}</span>
                {candidate.email && <small>{candidate.email}</small>}
              </label>
            ))}
            {!filteredCandidates.length && <div className="ms-uploader-empty">{candidates.length ? '未找到匹配用户' : '暂无已启用用户'}</div>}
          </div>
          <div className="ms-uploader-footer">
            <span>已选 {selectedNames.length} 人</span>
            <button type="button" disabled={!selectedNames.length} onClick={() => selectedCandidates.forEach((candidate) => onToggle(candidate.id, false))}>清空</button>
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

function UploaderSummary({ candidates, selected }: { candidates: any[]; selected?: Set<string> }) {
  const names = candidates
    .filter((candidate) => selected?.has(candidate.id))
    .map((candidate) => candidate.displayName || candidate.email || candidate.id);
  if (!names.length) return <span className="ms-muted">未配置</span>;
  return <span className="ms-uploader-summary" title={names.join('、')}>{names.length <= 3 ? names.join('、') : `${names.slice(0, 3).join('、')} 等 ${names.length} 人`}</span>;
}

function ConfigSystemTable({
  rows,
  projects,
  uploaderDrafts,
  uploaderCandidates,
  onSelect,
}: {
  rows: any[];
  projects: any[];
  uploaderDrafts: Record<string, Set<string>>;
  uploaderCandidates: any[];
  onSelect: (row: any) => void;
}) {
  const [visibleLimit, setVisibleLimit] = useState(100);
  useEffect(() => setVisibleLimit(100), [rows]);
  const projectName = (id: string) => {
    const p = projects.find((item) => item.id === id);
    return p ? `${p.code}（${p.name}）` : '-';
  };
  return (
    <>
      <div className="ms-table-wrap ms-table-rows-20">
        <table className="ms-table ms-config-table">
        <thead><tr><th>所属项目</th><th>名称</th><th>代号</th><th>一级系统负责人（系统级 000）</th><th>操作</th></tr></thead>
        <tbody>
          {rows.slice(0, visibleLimit).map((row) => {
            const scopeKey = uploaderScopeKey(row.id, null);
            return (
              <tr key={row.id}>
                <td>{projectName(row.projectId)}</td>
                <td>{row.name}</td>
                <td>{row.code}</td>
                <td><UploaderSummary candidates={uploaderCandidates} selected={uploaderDrafts[scopeKey]} /></td>
                <td>
                  <div className="ms-config-owner-actions">
                    <button className="ms-row-action" onClick={() => onSelect(row)} title="编辑系统"><Pencil size={16} /></button>
                  </div>
                </td>
              </tr>
            );
          })}
          {!rows.length && <tr><td colSpan={5} className="ms-table-empty">请先选择项目</td></tr>}
        </tbody>
        </table>
      </div>
      {rows.length > visibleLimit && <TableMoreButton onClick={() => setVisibleLimit((value) => value + 100)} />}
    </>
  );
}

function ConfigSubsystemTable({
  rows,
  systems,
  uploaderDrafts,
  uploaderCandidates,
  onDelete,
  onSelect,
}: {
  rows: any[];
  systems: any[];
  uploaderDrafts: Record<string, Set<string>>;
  uploaderCandidates: any[];
  onDelete: (row: any) => void;
  onSelect: (row: any) => void;
}) {
  const [visibleLimit, setVisibleLimit] = useState(100);
  useEffect(() => setVisibleLimit(100), [rows]);
  const systemName = (id: string) => {
    const s = systems.find((item) => item.id === id);
    return s ? `${s.code}（${s.name}）` : '-';
  };
  return (
    <>
      <div className="ms-table-wrap ms-table-rows-20">
        <table className="ms-table ms-config-table">
        <thead><tr><th>所属系统</th><th>名称</th><th>代号</th><th>二级系统负责人</th><th>操作</th></tr></thead>
        <tbody>
          {rows.slice(0, visibleLimit).map((row) => {
            const scopeKey = uploaderScopeKey(row.systemId, row.id);
            return (
              <tr key={row.id}>
                <td>{systemName(row.systemId)}</td>
                <td>{row.name}</td>
                <td>{row.code}</td>
                <td><UploaderSummary candidates={uploaderCandidates} selected={uploaderDrafts[scopeKey]} /></td>
                <td>
                  <div className="ms-config-owner-actions">
                    <button className="ms-row-action" onClick={() => onSelect(row)} title="编辑二级系统"><Pencil size={16} /></button>
                    <button className="ms-row-action danger" onClick={() => onDelete(row)} title="删除二级系统"><Trash2 size={16} /></button>
                  </div>
                </td>
              </tr>
            );
          })}
          {!rows.length && <tr><td colSpan={5} className="ms-table-empty">请先选择项目和所属系统</td></tr>}
        </tbody>
        </table>
      </div>
      {rows.length > visibleLimit && <TableMoreButton onClick={() => setVisibleLimit((value) => value + 100)} />}
    </>
  );
}

function ProjectMembersEditor({
  projects,
  users,
  memberDrafts,
  selectedProjectId,
  setSelectedProjectId,
  toggleProjectMember,
  saveProjectMembers,
}: {
  projects: any[];
  users: any[];
  memberDrafts: Record<string, Set<string>>;
  selectedProjectId: string;
  setSelectedProjectId: (id: string) => void;
  toggleProjectMember: (projectId: string, userId: string, checked: boolean) => void;
  saveProjectMembers: (projectId: string) => void;
}) {
  const [visibleLimit, setVisibleLimit] = useState(100);
  const visibleProjects = selectedProjectId ? projects.filter((project) => project.id === selectedProjectId) : projects;
  const visibleUsers = users.slice(0, visibleLimit);
  useEffect(() => setVisibleLimit(100), [users, selectedProjectId]);
  return (
    <div className="ms-members-area">
      <div className="ms-member-filter">
        <label>项目
          <select value={selectedProjectId || ''} onChange={(e) => setSelectedProjectId(e.target.value)}>
            <option value="">全部项目</option>
            {projects.map((project) => <option key={project.id} value={project.id}>{project.code}（{project.name}）</option>)}
          </select>
        </label>
      </div>
      {visibleProjects.map((project) => (
        <div className="ms-member-project" key={project.id}>
          <div className="ms-member-project-head">
            <div><b>{project.name}</b><span>{project.code}</span></div>
            <button className="ms-primary" onClick={() => saveProjectMembers(project.id)}>保存成员</button>
          </div>
          {!users.length ? <div className="ms-empty">暂无可分配用户。请先在用户角色中授予 Admin 或 User 角色。</div> : (
            <div className="ms-member-grid">
              {visibleUsers.map((user) => {
                const checked = Boolean(memberDrafts[project.id]?.has(user.id));
                return (
                  <label className="ms-member-check" key={`${project.id}-${user.id}`}>
                    <input type="checkbox" checked={checked} onChange={(e) => toggleProjectMember(project.id, user.id, e.target.checked)} />
                    <span>{user.displayName || user.email || user.feishuOpenId}</span>
                    <em>{user.role}</em>
                  </label>
                );
              })}
            </div>
          )}
          {users.length > visibleLimit && <TableMoreButton onClick={() => setVisibleLimit((value) => value + 100)} />}
        </div>
      ))}
    </div>
  );
}

function UsersPanel({ data, refresh, setMessage }: any) {
  const [selectedUsers, setSelectedUsers] = useState<EnterpriseUser[]>([]);
  const [form, setForm] = useState<any>({ role: 'User', projectIds: [] });
  const [batchOpen, setBatchOpen] = useState(false);
  const [batchNames, setBatchNames] = useState('');
  const [batchForm, setBatchForm] = useState<any>({ role: 'User', projectIds: [] });
  const [batchResults, setBatchResults] = useState<Array<{
    inputName: string;
    status: 'matched' | 'missing' | 'ambiguous';
    user?: EnterpriseUser;
  }>>([]);
  const [batchStatus, setBatchStatus] = useState<'idle' | 'resolving' | 'resolved' | 'importing'>('idle');
  const [editingProjectsUserId, setEditingProjectsUserId] = useState('');
  const [transferDraft, setTransferDraft] = useState<{ source: any; targetUserId: string } | null>(null);
  const [visibleLimit, setVisibleLimit] = useState(100);
  const users = asArray<any>(data?.users);
  useEscapeClose(Boolean(transferDraft || batchOpen), () => {
    if (transferDraft) setTransferDraft(null);
    else setBatchOpen(false);
  });

  useEffect(() => setVisibleLimit(100), [data?.users]);

  const userProjectIds = (userId: string) => asArray<any>(data?.projectMembers).filter((m) => m.userId === userId).map((m) => m.projectId);
  const projectLabel = (projectId: string) => {
    const project = asArray<any>(data?.projects).find((p) => p.id === projectId);
    return project ? project.code : '';
  };
  const roleLabel = (role: string) => role === 'Superadmin' ? '超级管理员' : role === 'Admin' ? '管理员' : '普通用户';

  const toggleFormProject = (projectId: string, checked: boolean) => {
    const current = new Set(form.projectIds || []);
    if (checked) current.add(projectId);
    else current.delete(projectId);
    setForm({ ...form, projectIds: Array.from(current) });
  };

  const enterpriseDisplayName = (user: EnterpriseUser) => {
    const name = user?.name;
    return typeof name === 'string' ? name : name?.zh_cn || name?.en_us || '';
  };

  const enterpriseApaasUserId = (user: EnterpriseUser) => String(user?.user_id || (user as any)?.userID || '').trim();
  const enterpriseUserId = (user: EnterpriseUser) => String(user?.larkUserId || (user as any)?.larkUserID || user?.user_id || '').trim();

  const openBatchImport = () => {
    setBatchForm({ role: form.role, projectIds: [...(form.projectIds || [])] });
    setBatchNames('');
    setBatchResults([]);
    setBatchStatus('idle');
    setBatchOpen(true);
  };

  const closeBatchImport = () => {
    if (batchStatus === 'resolving' || batchStatus === 'importing') return;
    setBatchOpen(false);
  };

  const toggleBatchProject = (projectId: string, checked: boolean) => {
    const current = new Set(batchForm.projectIds || []);
    if (checked) current.add(projectId);
    else current.delete(projectId);
    setBatchForm({ ...batchForm, projectIds: Array.from(current) });
  };

  const resolveBatchUsers = async () => {
    try {
      const names = parseBulkUserNames(batchNames);
      if (!names.length) throw new Error('请粘贴至少一个用户名');
      if (names.length > 200) throw new Error('单次最多批量导入 200 个用户');
      setBatchStatus('resolving');
      setBatchResults([]);
      const resolved: typeof batchResults = [];
      for (let offset = 0; offset < names.length; offset += 5) {
        const chunk = names.slice(offset, offset + 5);
        const chunkResults = await Promise.all(chunk.map(async (inputName) => {
          const response = await searchUsers({ query: inputName, pageSize: 100 });
          const candidates = asArray<any>(response?.data?.userList)
            .map((item) => searchUserInfoToUser(item, 'lark').raw)
            .filter((item): item is EnterpriseUser => Boolean(item));
          const exactMatches = Array.from(new Map(
            candidates
              .filter((candidate) => normalizeEnterpriseUserName(enterpriseDisplayName(candidate)) === normalizeEnterpriseUserName(inputName))
              .map((candidate) => [enterpriseUserId(candidate), candidate]),
          ).values()).filter((candidate) => enterpriseUserId(candidate));
          if (exactMatches.length === 1) return { inputName, status: 'matched' as const, user: exactMatches[0] };
          if (!exactMatches.length) return { inputName, status: 'missing' as const };
          return { inputName, status: 'ambiguous' as const };
        }));
        resolved.push(...chunkResults);
      }
      setBatchResults(resolved);
      setBatchStatus('resolved');
    } catch (error) {
      setBatchStatus('idle');
      setMessage(displayError(error), true);
    }
  };

  const importBatchUsers = async () => {
    try {
      if (!batchResults.length || batchResults.some((item) => item.status !== 'matched')) {
        throw new Error('请先修正未匹配或重名的用户名并重新解析');
      }
      const matchedUsers = batchResults.map((item) => item.user).filter((item): item is EnterpriseUser => Boolean(item));
      setBatchStatus('importing');
      const result = await modelSyncApi.saveUsers({
        role: batchForm.role,
        projectIds: batchForm.projectIds || [],
        users: matchedUsers.map((item) => ({
          feishuUserId: enterpriseUserId(item),
          apaasUserId: enterpriseApaasUserId(item),
          displayName: enterpriseDisplayName(item),
          email: item?.email || '',
        })),
      });
      setBatchOpen(false);
      setMessage(`已批量导入 ${result?.count || matchedUsers.length} 个用户`);
      await refresh();
    } catch (error) {
      setBatchStatus('resolved');
      setMessage(displayError(error), true);
    }
  };

  const addUsers = async () => {
    try {
      const cleanUsers = selectedUsers
        .map((item) => ({ item, userId: enterpriseUserId(item), displayName: enterpriseDisplayName(item) }))
        .filter((item) => item.userId && item.displayName);
      if (!cleanUsers.length) throw new Error('请选择企业内飞书用户');
      const uniqueUsers = Array.from(new Map(cleanUsers.map((item) => [item.userId, item])).values());
      for (const selected of uniqueUsers) {
        await modelSyncApi.saveUser({
          ...form,
          feishuUserId: selected.userId,
          apaasUserId: enterpriseApaasUserId(selected.item),
          displayName: selected.displayName,
          email: selected.item?.email || '',
        });
      }
      setMessage(uniqueUsers.length > 1 ? `已添加 ${uniqueUsers.length} 个用户` : '用户已添加');
      setSelectedUsers([]);
      setForm({ role: 'User', projectIds: [] });
      await refresh();
    } catch (error) {
      setMessage(displayError(error), true);
    }
  };

  const updateRole = async (id: string, role: string, enabled: boolean) => {
    try {
      await modelSyncApi.setUserRole(id, { role, enabled });
      setMessage('用户角色已更新');
      await refresh();
    } catch (error) {
      setMessage(displayError(error), true);
    }
  };

  const updateProjects = async (userId: string, projectIds: string[]) => {
    try {
      await modelSyncApi.setUserProjects(userId, projectIds);
      setMessage('用户项目权限已更新');
      setEditingProjectsUserId('');
      await refresh();
    } catch (error) {
      setMessage(displayError(error), true);
    }
  };

  const deleteUser = async (targetUser: any) => {
    const name = targetUser.displayName || targetUser.email || targetUser.feishuOpenId || '该用户';
    if (!window.confirm(`确认删除用户 ${name}？历史生成和上传记录会保留。`)) return;
    try {
      await modelSyncApi.deleteUser(targetUser.id);
      setMessage('用户已删除');
      await refresh();
    } catch (error) {
      setMessage(displayError(error), true);
    }
  };

  const confirmTransferUserData = async () => {
    if (!transferDraft?.source || !transferDraft.targetUserId) {
      setMessage('请选择接收数据的在职员工', true);
      return;
    }
    const sourceName = transferDraft.source.displayName || transferDraft.source.email || transferDraft.source.feishuOpenId;
    const target = users.find((item) => item.id === transferDraft.targetUserId);
    const targetName = target?.displayName || target?.email || target?.feishuOpenId || '目标员工';
    const ok = window.confirm(`确认将 ${sourceName} 创建的数据和历史记录转移给 ${targetName}？该操作会改变记录归属，不能自动撤销。`);
    if (!ok) return;
    try {
      await modelSyncApi.transferUserData(transferDraft.source.id, transferDraft.targetUserId);
      setTransferDraft(null);
      setMessage(`已将 ${sourceName} 的数据转移给 ${targetName}`);
      await refresh();
    } catch (error) {
      setMessage(displayError(error), true);
    }
  };

  return (
    <section className="ms-panel ms-user-management">
      <div className="ms-user-top">
        <h3>用户管理</h3>
        <p>管理应用级用户及其全局角色和项目访问权限。</p>
        <div className="ms-user-add">
          <div className="ms-enterprise-user-select">
            <span>选择企业用户</span>
            <UserSelect
              accountType="lark"
              triggerType="search"
              classNames={{
                root: 'ms-enterprise-user-root',
                trigger: 'ms-enterprise-user-trigger',
                tag: 'ms-enterprise-user-tag',
                popover: 'ms-enterprise-user-popover',
                search: 'ms-enterprise-user-search',
              }}
              multiple
              maxTagCount={6}
              valueType="object"
              value={selectedUsers}
              onChange={(value) => setSelectedUsers(Array.isArray(value) ? value as EnterpriseUser[] : [])}
              placeholder="搜索姓名、邮箱或飞书用户"
            />
          </div>
          <label>角色
            <select value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })}>
              <option value="User">普通用户</option>
              <option value="Admin">管理员</option>
              <option value="Superadmin">超级管理员</option>
            </select>
          </label>
          <div className="ms-user-project-picker">
            <span>项目权限</span>
            <div>
              {asArray<any>(data?.projects).map((project) => (
                <label key={project.id}>
                  <input type="checkbox" checked={(form.projectIds || []).includes(project.id)} onChange={(e) => toggleFormProject(project.id, e.target.checked)} />
                  {project.code}
                </label>
              ))}
            </div>
          </div>
          <div className="ms-user-add-actions">
            <button className="ms-secondary ms-icon-button" onClick={openBatchImport}><ClipboardPaste size={16} />批量导入用户</button>
            <button className="ms-primary ms-icon-button" onClick={addUsers}><Users size={16} />添加</button>
          </div>
        </div>
      </div>

      <div className="ms-user-list">
        <div className="ms-user-list-head"><h3>用户列表</h3><span>{users.length} 人</span></div>
        <div className="ms-table-wrap ms-table-rows-20">
          <table className="ms-table ms-users-table">
            <thead><tr><th>用户</th><th>角色</th><th>项目权限</th><th>启用</th><th>操作</th></tr></thead>
            <tbody>
              {users.slice(0, visibleLimit).map((u) => {
                const projectIds = userProjectIds(u.id);
                const roleId = `role-${u.id}`;
                const enabledId = `enabled-${u.id}`;
                return (
                  <tr key={u.id}>
                    <td>
                      <div className="ms-user-cell">
                        <span>{u.displayName || u.email || u.feishuOpenId}</span>
                      </div>
                    </td>
                    <td>
                      <select defaultValue={u.role} id={roleId}>
                        <option value="User">普通用户</option>
                        <option value="Admin">管理员</option>
                        <option value="Superadmin">超级管理员</option>
                      </select>
                    </td>
                    <td>
                      <div className="ms-project-tags">
                        {u.role === 'Superadmin' ? <span className="ms-muted">全部项目</span> : projectIds.length ? projectIds.map((id) => <b key={id}>{projectLabel(id)}</b>) : <span className="ms-muted">无项目权限</span>}
                        {u.role !== 'Superadmin' && <button className="ms-row-action" onClick={() => setEditingProjectsUserId(editingProjectsUserId === u.id ? '' : u.id)} title="编辑项目权限"><Pencil size={16} /></button>}
                      </div>
                      {editingProjectsUserId === u.id && (
                        <ProjectPermissionEditor
                          projects={asArray(data?.projects)}
                          initialProjectIds={projectIds}
                          onSave={(ids) => updateProjects(u.id, ids)}
                        />
                      )}
                    </td>
                    <td><input type="checkbox" defaultChecked={u.enabled} id={enabledId} /></td>
                    <td>
                      <div className="ms-user-actions">
                        <button
                          className="ms-secondary"
                          onClick={() => updateRole(u.id, (document.getElementById(roleId) as HTMLSelectElement).value, (document.getElementById(enabledId) as HTMLInputElement).checked)}
                        >
                          保存
                        </button>
                        <button className="ms-secondary" onClick={() => setTransferDraft({ source: u, targetUserId: '' })}>
                          转移数据
                        </button>
                        <button className="ms-row-action danger" onClick={() => deleteUser(u)} title="删除用户" aria-label="删除用户">
                          <Trash2 size={16} />
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {users.length > visibleLimit && <TableMoreButton onClick={() => setVisibleLimit((value) => value + 100)} />}
      </div>
      {batchOpen && (
        <div className="ms-precheck-dialog" role="dialog" aria-modal="true" aria-label="批量导入用户">
          <div className="ms-precheck-card ms-batch-user-dialog">
            <div className="ms-result-head">
              <h3>批量导入用户</h3>
              <button className="ms-row-action" onClick={closeBatchImport} disabled={batchStatus === 'resolving' || batchStatus === 'importing'} title="关闭">
                <X size={18} />
              </button>
            </div>
            <p className="ms-dialog-note">粘贴企业通讯录中的用户名，每行一个；也支持使用逗号或分号分隔。该批次用户统一使用下方角色和项目权限。</p>
            <textarea
              value={batchNames}
              onChange={(event) => {
                setBatchNames(event.target.value);
                setBatchResults([]);
                setBatchStatus('idle');
              }}
              rows={8}
              placeholder={'张三\n李四\n王五'}
              disabled={batchStatus === 'resolving' || batchStatus === 'importing'}
            />
            <div className="ms-batch-user-settings">
              <label>本批次角色
                <select value={batchForm.role} disabled={batchStatus === 'importing'} onChange={(event) => setBatchForm({ ...batchForm, role: event.target.value })}>
                  <option value="User">普通用户</option>
                  <option value="Admin">管理员</option>
                  <option value="Superadmin">超级管理员</option>
                </select>
              </label>
              <div className="ms-user-project-picker">
                <span>本批次项目权限</span>
                <div>
                  {asArray<any>(data?.projects).map((project) => (
                    <label key={project.id}>
                      <input
                        type="checkbox"
                        checked={(batchForm.projectIds || []).includes(project.id)}
                        disabled={batchStatus === 'importing'}
                        onChange={(event) => toggleBatchProject(project.id, event.target.checked)}
                      />
                      {project.code}
                    </label>
                  ))}
                </div>
              </div>
            </div>
            {batchResults.length > 0 && (
              <div className="ms-batch-user-results">
                <div className="ms-batch-user-summary">
                  <span>已匹配 {batchResults.filter((item) => item.status === 'matched').length} 人</span>
                  {batchResults.some((item) => item.status !== 'matched') && (
                    <b>有 {batchResults.filter((item) => item.status !== 'matched').length} 项需要修正</b>
                  )}
                </div>
                <div className="ms-table-wrap">
                  <table className="ms-table">
                    <thead><tr><th>输入用户名</th><th>匹配结果</th></tr></thead>
                    <tbody>
                      {batchResults.map((item) => (
                        <tr key={item.inputName}>
                          <td>{item.inputName}</td>
                          <td>
                            {item.status === 'matched' && <span className="ms-batch-match-ok">已匹配：{enterpriseDisplayName(item.user!)}</span>}
                            {item.status === 'missing' && <span className="ms-batch-match-error">未找到同名企业用户</span>}
                            {item.status === 'ambiguous' && <span className="ms-batch-match-error">存在多个同名用户，请改用现有单用户搜索入口选择</span>}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
            <div className="ms-actions">
              <button className="ms-secondary" onClick={closeBatchImport} disabled={batchStatus === 'resolving' || batchStatus === 'importing'}>取消</button>
              <button className="ms-secondary" onClick={resolveBatchUsers} disabled={!batchNames.trim() || batchStatus === 'resolving' || batchStatus === 'importing'}>
                {batchStatus === 'resolving' ? '正在匹配...' : batchResults.length ? '重新解析' : '解析用户名'}
              </button>
              <button
                className="ms-primary"
                onClick={importBatchUsers}
                disabled={!batchResults.length || batchResults.some((item) => item.status !== 'matched') || batchStatus === 'importing'}
              >
                {batchStatus === 'importing' ? '正在导入...' : `确认导入${batchResults.length ? `（${batchResults.length}）` : ''}`}
              </button>
            </div>
          </div>
        </div>
      )}

      {transferDraft && (
        <div className="ms-precheck-dialog" role="dialog" aria-modal="true">
          <div className="ms-precheck-card ms-transfer-card">
            <div className="ms-result-head">
              <h3>离职员工数据转移</h3>
            </div>
            <p className="ms-transfer-note">
              将 {transferDraft.source.displayName || transferDraft.source.email || transferDraft.source.feishuOpenId} 创建的数据和历史记录转移给指定在职员工。转移后记录归属会显示为接收员工。
            </p>
            <label>接收员工
              <select value={transferDraft.targetUserId} onChange={(e) => setTransferDraft({ ...transferDraft, targetUserId: e.target.value })}>
                <option value="">请选择在职员工</option>
                {users.filter((item) => item.id !== transferDraft.source.id && item.enabled !== false).map((item) => (
                  <option key={item.id} value={item.id}>{item.displayName || item.email || item.feishuOpenId}</option>
                ))}
              </select>
            </label>
            <div className="ms-actions">
              <button className="ms-secondary" onClick={() => setTransferDraft(null)}>取消</button>
              <button className="ms-primary" disabled={!transferDraft.targetUserId} onClick={confirmTransferUserData}>确认转移</button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}

function ProjectPermissionEditor({ projects, initialProjectIds, onSave }: { projects: any[]; initialProjectIds: string[]; onSave: (ids: string[]) => void }) {
  const [selected, setSelected] = useState<Set<string>>(() => new Set(initialProjectIds));
  const toggle = (id: string, checked: boolean) => {
    const next = new Set(selected);
    if (checked) next.add(id);
    else next.delete(id);
    setSelected(next);
  };
  return (
    <div className="ms-project-editor">
      <div>
        {projects.map((project) => (
          <label key={project.id}>
            <input type="checkbox" checked={selected.has(project.id)} onChange={(e) => toggle(project.id, e.target.checked)} />
            {project.code}（{project.name}）
          </label>
        ))}
      </div>
      <button className="ms-primary" onClick={() => onSave(Array.from(selected))}>保存项目权限</button>
    </div>
  );
}

function HelpPanel({ data }: any) {
  const role = data?.user?.role || 'User';
  const isAdmin = role === 'Admin' || role === 'Superadmin';
  const isSuper = role === 'Superadmin';
  const roleName = role === 'Superadmin' ? '超级管理员' : role === 'Admin' ? '管理员' : '普通用户';
  const projectCount = asArray<any>(data?.projects).length;
  const guides = [
    {
      id: 'number',
      title: '模型号生成',
      summary: '按项目结构生成模型号，并查询或导出本人生成记录。',
      steps: [
        '进入“模型号生成”，依次选择项目、系统、子系统和模型类型。',
        '填写生成数量后点击“生成模型号”，确认最近一次生成结果。',
        '在“模型号生成记录”中按项目、系统、子系统筛选历史记录。',
        '需要留档时点击导出表格，系统将生成 xlsx 文件。',
      ],
    },
    {
      id: 'upload',
      title: '模型上传/下载',
      summary: '选择完整模型文件夹上传，或将指定子系统模型下载到本机目标位置。',
      steps: [
        '进入“模型上传/下载”后，只能选择本人被配置为负责人的二级子系统；负责人可以上传该目标子系统需要的任何已生成模型号。',
        '点击“选择完整模型文件夹”，一次只选择一个完整模型文件夹，不支持单文件或多个根目录；无需再区分 Home 区和 Public 区。',
        '点击“模型上传”后立即进入预检弹窗。浏览器只在本机增量计算文件 SHA-256，不会把源文件上传到网页或妙搭云端。',
        '本子系统模型会按哈希判断首次上传、未变化或升版；非法后缀、未生成模型号、哈希失败、运行中备份和无效顶层模型属于硬阻断。',
        '跨子系统模型在所属子系统尚无基线时，确认后可上传为当前目标的临时实例；所属子系统以后建立正式基线时会再次核对这些实例。',
        '跨子系统模型已有正式基线时：本地内容一致则由 Agent 直接复制基线；内容不一致时只能选择使用现有基线，或取消并申请新模型号。',
        '所有上传任务均绑定当前提交用户，只能由该用户办公电脑上的本机 Agent 执行；未部署时按页面下载链接安装，已部署但离线时先唤醒本机 Agent。',
        'Agent 执行前会复核源文件哈希和目标文件快照；目标状态变化时拒绝覆盖，覆盖前先备份旧文件。',
        'Agent 完成上传后，会在目标子系统文件夹内追加维护 upload_log.md，记录本次上传批次、文件明细、状态和备份快照。',
        '未选择顶层模型时系统保持为空，不会自动指定；每个模型按 1.0、1.1 至 1.9、2.0 的顺序独立升版。',
        '下载时先选择项目、系统和子系统，再点击“模型下载”；由本机 Agent 弹出目标位置选择窗口并导出对应 Model 文件夹。',
        '在页面底部确认最近一次上传记录、版本号及状态，刷新或重新登录不会清空记录。',
      ],
    },
    {
      id: 'records',
      title: '记录查询',
      summary: isAdmin ? '查询所有用户的模型号与上传记录并执行导出。' : '查询本人模型号与上传记录并执行导出。',
      steps: [
        `模型号生成记录默认展示${isAdmin ? '所有用户' : '本人'}记录，可按项目、系统、子系统${isAdmin ? '、创建人' : ''}筛选。`,
        `上传记录默认展示${isAdmin ? '所有用户' : '本人'}记录，可按项目、系统、子系统${isAdmin ? '、上传人' : ''}筛选。`,
        '“最新记录”不要求先选择项目、系统或子系统；点击后显示所有子系统各自最近一次上传记录，再次点击恢复完整记录。',
        '模型号生成记录可导出为 xlsx 表格；点击上传记录后的“查看详情”可查看该批次全部模型、版本号、文件名和执行状态。',
        '点击“加载更多”每次继续加载 100 条记录；筛选修改后需点击搜索按钮刷新结果。',
      ],
    },
    {
      id: 'modelManage',
      title: '模型号管理',
      summary: '按任务块组织本人已申请的模型号，维护部件描述、状态和层级关系。',
      steps: [
        '进入“模型号管理”，先按项目、系统、子系统筛选号源；系统级模型号也按系统级子系统处理。',
        '在任务块下拉框中选择已有任务块，或点击下拉框顶部的新建入口创建任务块；同一子系统下任务块名称不能重复。',
        '常用任务块可设为默认任务块，后续进入页面时快速恢复项目、系统、子系统和任务块选择。',
        '在表格第一列模型号后的加号中添加子项模型号；新增模型号只能从本人已申请且未作为主记录添加过的模型号中选择。',
        '需要在不同分支复用同一模型号时，使用“复制已有记录”入口或复制粘贴方式添加引用记录；引用记录只复制主记录信息，不能单独修改，避免同一模型号被改乱。',
        '通过拖拽可调整同层级顺序，也可把一条或多条记录挂到任意父级模型号下；拖到表格上、下边缘时会自动滚动，悬停在折叠父项中央可展开。排序仅在同层级内生效，不打乱父子结构。',
        '选中任务块后，点击顶部刷新按钮左侧的“导出”，下载包含全部层级（含折叠子项）的 XLSX 表格，文件名为“项目-系统代号+子系统代号-任务块名称_日期”。',
        '点击“删除任务块”并确认可删除任务块及块内记录；若主记录仍被其他任务块引用，需先移除外部引用或移动主记录。删除默认任务块后会一并清除默认设置。',
        '每行“复制文件名”会复制“模型号+描述（部件名称）”组合；删除主记录前需先删除该主记录的所有引用记录。',
        '“系统状态”读取该模型号对应的上传状态，用于判断模型文件是否已经上传或是否仍处于失败、排队等状态。',
      ],
    },
    {
      id: 'config',
      title: '项目配置',
      summary: `维护项目、系统、子系统和项目成员；当前共 ${projectCount} 个项目。`,
      show: isAdmin,
      steps: [
        '先创建或编辑项目，再在系统配置中选择项目并维护该项目下的系统。',
        '在系统配置中选择项目，填写系统信息和一级系统负责人后统一保存；该负责人拥有系统级 000 上传权限。',
        '在子系统配置中先选择项目和所属一级系统，填写二级系统信息及负责人后统一保存；下方清单只显示当前一级系统的数据。',
        '编辑已有系统时点击表格中的铅笔按钮；没有业务数据的二级系统可删除，已有模型号、上传记录或模型号管理数据时禁止删除。',
        '一级和二级系统负责人均可多选；未配置负责人时对应范围禁止上传。',
        '在项目成员页逐项目勾选已授权用户，保存后项目权限立即生效。',
        '批量维护时先下载模板，在负责人列填写企业用户姓名或邮箱，多人用顿号、逗号或分号分隔；导入负责人会自动补充对应项目成员。',
      ],
    },
    {
      id: 'operations',
      title: '系统运维',
      summary: '查看日志、备份、Agent 心跳并维护企业共享盘路径。',
      show: isSuper,
      steps: [
        '按日期、级别、动作和用户名筛选系统日志，异常排查后可导出日志。',
        '检查备份任务、Leader 租约和 Agent 心跳，确认至少一个 Agent 在线。',
        '配置正式模型、备份和隔离目录的企业共享盘路径并保存。',
        '共享盘路径不可通过 HTTP 访问；应用只提交任务，实际文件读写全部由内网 Agent 完成。',
      ],
    },
    {
      id: 'users',
      title: '用户管理',
      summary: '从企业通讯录添加飞书用户，配置角色和项目权限。',
      show: isSuper,
      steps: [
        '进入“用户管理”，通过企业飞书用户选择器搜索并可一次选择多个企业成员。',
        '设置普通用户、管理员或超级管理员角色，并勾选可访问项目。',
        '点击添加后确认用户列表中的角色、状态和项目权限。',
        '后续可直接修改角色、启停账号、编辑项目权限或删除用户；收到应用链接不会自动获得权限。',
      ],
    },
  ].filter((guide) => guide.show !== false);
  const [selectedGuideId, setSelectedGuideId] = useState(guides[0]?.id || 'number');
  const selectedGuide = guides.find((guide) => guide.id === selectedGuideId) || guides[0];

  return (
    <section className="ms-help">
      <div className="ms-section-intro">当前角色：{roleName}。以下内容仅展示该角色可执行的操作。</div>
      <div className="ms-help-grid">
        {guides.map((guide) => (
          <button
            className={`ms-help-action ${selectedGuide?.id === guide.id ? 'active' : ''}`}
            key={guide.id}
            onClick={() => setSelectedGuideId(guide.id)}
          >
            <strong>{guide.title}</strong>
            <span>{guide.summary}</span>
          </button>
        ))}
      </div>
      {selectedGuide ? (
        <div className="ms-help-card ms-help-detail">
          <div>
            <h3>{selectedGuide.title}操作流程</h3>
            <p>{selectedGuide.summary}</p>
          </div>
          <ol>
            {selectedGuide.steps.map((step) => <li key={step}>{step}</li>)}
          </ol>
        </div>
      ) : null}
    </section>
  );
}

function configValue(data: any, key: string) {
  return asArray<any>(data?.configs).find((item) => item.key === key)?.value || '';
}

function csvCell(value: unknown) {
  return `"${String(value ?? '').replace(/"/g, '""')}"`;
}

function downloadCsv(filename: string, content: string) {
  const blob = new Blob([`\uFEFF${content}`], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

function uploadStatusLabel(status: string) {
  if (status === 'success') return '成功';
  if (status === 'skipped') return '未变化';
  if (['failed', 'partial_failed', 'canceled'].includes(status)) return '失败';
  return '排队中';
}

function uploadStatusClass(status: string) {
  if (['success', 'skipped'].includes(status)) return 'success';
  if (['failed', 'partial_failed', 'canceled'].includes(status)) return 'failed';
  return 'pending';
}

function actionLabel(action: string) {
  const labels: Record<string, string> = {
    allocate_numbers: '生成模型号',
    upload_submitted: '模型上传',
    upload_finished: '模型上传',
    upload_precheck_blocked: '上传预检',
    upload_precheck_completed: '上传预检',
    config_changed: '系统配置',
    project_saved: '系统配置',
    system_saved: '系统配置',
    subsystem_saved: '系统配置',
    role_changed: '用户管理',
    user_saved: '用户管理',
    user_projects_changed: '用户管理',
    login_success: '用户登录',
  };
  return labels[action] || action || '-';
}

function statusClass(status: string) {
  if (['success', 'finished', 'ok'].includes(status)) return 'success';
  if (['failed', 'error'].includes(status)) return 'error';
  if (['running', 'pending'].includes(status)) return 'warn';
  return '';
}

function isAgentOnline(agent: any) {
  const value = agent?.last_seen_at || agent?.lastSeenAt;
  if (!value) return false;
  return Date.now() - new Date(String(value)).getTime() < 90 * 1000;
}

function agentAge(agent: any) {
  const value = agent?.last_seen_at || agent?.lastSeenAt;
  if (!value) return '';
  const minutes = Math.max(0, Math.round((Date.now() - new Date(String(value)).getTime()) / 60000));
  if (minutes < 1) return '刚刚';
  if (minutes < 60) return `${minutes} 分钟前`;
  if (minutes < 1440) return `${Math.round(minutes / 60)} 小时前`;
  return `${Math.round(minutes / 1440)} 天前`;
}

function OpsLogsTable({ logs, loading, compact }: { logs: any[]; loading: boolean; compact?: boolean }) {
  return (
    <div className={`ms-table-wrap ${compact ? 'ms-table-rows-10' : 'ms-table-rows-20'}`}>
      <table className="ms-table ms-ops-log-table">
        <thead>
          <tr>
            <th>时间</th>
            <th>级别</th>
            <th>用户</th>
            <th>动作</th>
            <th>详情</th>
          </tr>
        </thead>
        <tbody>
          {!logs.length ? (
            <tr><td colSpan={5} className="ms-table-empty">{loading ? '正在加载系统日志...' : '暂无系统日志'}</td></tr>
          ) : logs.map((log, idx) => (
            <tr key={log.id || idx}>
              <td>{formatTime(log.created_at || log.createdAt)}</td>
              <td><em className={`ms-level ${log.level || 'info'}`}>{String(log.level || 'info').toUpperCase()}</em></td>
              <td>{log.user_name || log.userName || '-'}</td>
              <td>{actionLabel(log.action)}</td>
              <td>{log.message || '-'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function OpsPanel({ data, refresh, setMessage }: any) {
  const [ops, setOps] = useState<any>({ logs: [], agents: asArray(data?.agents), backups: asArray(data?.backups) });
  const [filters, setFilters] = useState<any>({ startDate: '', endDate: '', level: '', action: '', user: '' });
  const [paths, setPaths] = useState({
    public_root: configValue(data, 'public_root') || '\\\\10.10.24.200\\Model_Sync\\Models',
    backup_root: configValue(data, 'backup_root') || '\\\\10.10.24.200\\Model_Sync\\Models_backups',
    quarantine_root: configValue(data, 'quarantine_root') || '\\\\10.10.24.200\\Model_Sync\\quarantine',
  });
  const [loading, setLoading] = useState(false);
  const [logLimit, setLogLimit] = useState(100);

  const loadOps = async () => {
    setLoading(true);
    try {
      setOps(await modelSyncApi.operations());
    } catch (error) {
      setMessage(displayError(error), true);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadOps();
  }, []);

  useEffect(() => {
    setPaths({
      public_root: configValue(data, 'public_root') || '\\\\10.10.24.200\\Model_Sync\\Models',
      backup_root: configValue(data, 'backup_root') || '\\\\10.10.24.200\\Model_Sync\\Models_backups',
      quarantine_root: configValue(data, 'quarantine_root') || '\\\\10.10.24.200\\Model_Sync\\quarantine',
    });
  }, [data?.configs]);

  const logs = asArray<any>(ops.logs);
  const userOptions = useMemo(() =>
    Array.from(new Set(logs.map((log) => log.user_name || log.userName).filter(Boolean)))
      .map((name) => ({ value: String(name), label: String(name) }))
  , [logs]);
  const actions = Array.from(new Set(logs.map((log) => log.action).filter(Boolean)));
  const filteredLogs = logs.filter((log) => {
    const createdAt = String(log.created_at || log.createdAt || '');
    const datePart = createdAt.slice(0, 10);
    const userText = String(log.user_name || log.userName || '');
    return (!filters.startDate || datePart >= filters.startDate)
      && (!filters.endDate || datePart <= filters.endDate)
      && (!filters.level || log.level === filters.level)
      && (!filters.action || log.action === filters.action)
      && (!filters.user || userText.includes(filters.user));
  });

  const exportLogs = () => {
    const header = ['时间', '级别', '用户', '动作', '详情'];
    const lines = filteredLogs.map((log) => [
      formatTime(log.created_at || log.createdAt),
      String(log.level || '').toUpperCase(),
      log.user_name || log.userName || '-',
      actionLabel(log.action),
      log.message || '-',
    ].map(csvCell).join(','));
    const blob = new Blob([[header.join(','), ...lines].join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `system-logs-${new Date().toISOString().slice(0, 10)}.csv`;
    link.click();
    URL.revokeObjectURL(url);
    setMessage(`已导出 ${filteredLogs.length} 条系统日志`);
  };

  const savePaths = async () => {
    try {
      await Promise.all(Object.entries(paths).map(([key, value]) => modelSyncApi.setConfig(key, value)));
      setMessage('共享盘路径配置已更新');
      await refresh();
      await loadOps();
    } catch (error) {
      setMessage(displayError(error), true);
    }
  };

  const backups = asArray<any>(ops.backups);
  const agents = asArray<any>(ops.agents);
  const latestBackup = backups[0];
  const leader = agents[0];
  const agentDisplayName = (agent: any) => agent?.ownerName || agent?.owner_name || agent?.agentName || agent?.agent_id || agent?.agentId || '-';

  return (
    <section className="ms-ops">
      <div className="ms-section-intro">排查故障、监控备份及 Agent 运行状态</div>

      <div className="ms-ops-stats">
        <div className="ms-ops-card">
          <h3><Database size={18} />备份任务</h3>
          <div className="ms-ops-kv"><span>队列任务</span><b>{backups.filter((item) => item.status === 'pending').length}</b></div>
          <div className="ms-ops-kv"><span>最近状态</span><em className={`ms-status-pill ${statusClass(latestBackup?.status)}`}>{latestBackup?.status || '暂无'}</em></div>
        </div>
        <div className="ms-ops-card">
          <h3><History size={18} />Leader 与租约</h3>
          <div className="ms-ops-kv"><span>当前 Leader</span><b>{agentDisplayName(leader) || '暂无'}</b></div>
          <div className="ms-ops-kv"><span>租约到期</span><b>{formatTime(leader?.last_seen_at || leader?.lastSeenAt)}</b></div>
          <div className="ms-ops-kv"><span>剩余时间</span><em>{agentAge(leader) || '-'}</em></div>
        </div>
        <div className="ms-ops-card">
          <h3><RadioTower size={18} />Agent 心跳</h3>
          <div className="ms-agent-list">
            {agents.length ? agents.slice(0, 4).map((agent) => (
              <div key={agent.agent_id || agent.agentId}>
                <span className={isAgentOnline(agent) ? 'online' : 'offline'} />
                <b>{agentDisplayName(agent)}</b>
                <em>{isAgentOnline(agent) ? agentAge(agent) : '离线'}</em>
              </div>
            )) : <div className="ms-empty">暂无 Agent 心跳</div>}
          </div>
        </div>
      </div>

      <div className="ms-ops-card ms-ops-path">
        <h3><Settings size={18} />共享盘路径配置</h3>
        <label>正式模型根目录<input value={paths.public_root} onChange={(e) => setPaths({ ...paths, public_root: e.target.value })} /></label>
        <label>备份根目录<input value={paths.backup_root} onChange={(e) => setPaths({ ...paths, backup_root: e.target.value })} /></label>
        <label>隔离根目录<input value={paths.quarantine_root} onChange={(e) => setPaths({ ...paths, quarantine_root: e.target.value })} /></label>
        <button className="ms-primary ms-icon-button" onClick={savePaths}><Settings size={16} />保存配置</button>
      </div>

      <div className="ms-ops-card ms-ops-logs">
        <div className="ms-ops-card-head">
          <h3><RadioTower size={18} />系统日志</h3>
          <button className="ms-secondary ms-icon-button" onClick={exportLogs}><Download size={16} />导出日志</button>
        </div>
        <div className="ms-ops-filters">
          <label>开始日期<input type="date" value={filters.startDate} onChange={(e) => setFilters({ ...filters, startDate: e.target.value })} /></label>
          <label>结束日期<input type="date" value={filters.endDate} onChange={(e) => setFilters({ ...filters, endDate: e.target.value })} /></label>
          <label>级别
            <select value={filters.level} onChange={(e) => setFilters({ ...filters, level: e.target.value })}>
              <option value="">全部</option>
              <option value="info">INFO</option>
              <option value="warn">WARN</option>
              <option value="error">ERROR</option>
            </select>
          </label>
          <label>动作
            <select value={filters.action} onChange={(e) => setFilters({ ...filters, action: e.target.value })}>
              <option value="">全部</option>
              {actions.map((action) => <option key={action} value={action}>{actionLabel(action)}</option>)}
            </select>
          </label>
          <label>用户
            <SearchableSelect
              value={filters.user}
              placeholder="全部用户"
              options={userOptions}
              onChange={(v) => setFilters({ ...filters, user: v })}
            />
          </label>
          <button className="ms-primary ms-icon-button" onClick={loadOps}><History size={16} />搜索</button>
        </div>
        <OpsLogsTable logs={filteredLogs.slice(0, logLimit)} loading={loading} compact />
        {filteredLogs.length > logLimit && <TableMoreButton onClick={() => setLogLimit((value) => value + 100)} />}
        <div className="ms-ops-table-foot">
          <span>共 {filteredLogs.length} 条记录</span>
          <span>1 / 1</span>
        </div>
      </div>
    </section>
  );
}

function NumberHistoryTable({ rows, loading, compact = false }: { rows: any[]; loading?: boolean; compact?: boolean }) {
  return (
    <div className={`ms-table-wrap ${compact ? 'ms-table-rows-10' : 'ms-table-rows-20'}`}>
      <table className="ms-table">
            <thead>
              <tr>
                <th>序号</th>
                <th>项目</th>
                <th>系统</th>
                <th>子系统</th>
                <th>类型</th>
                <th>模型号</th>
                <th>文件名</th>
                <th>创建时间</th>
                <th>创建人</th>
              </tr>
            </thead>
            <tbody>
              {!rows.length ? <tr><td colSpan={9} className="ms-table-empty">{loading ? '正在加载生成记录...' : '暂无模型号生成记录'}</td></tr> : rows.map((row, idx) => (
                <tr key={`${row.modelNumber || idx}-${row.createdAt || idx}`}>
                  <td>{idx + 1}</td>
                  <td>{row.project || '-'}</td>
                  <td>{row.system || '-'}</td>
                  <td>{row.subsystem || '-'}</td>
                  <td>{row.type || '-'}</td>
                  <td>{row.modelNumber || '-'}</td>
                  <td>{row.fileName || '未占用/未上传'}</td>
                  <td>{formatTime(row.createdAt)}</td>
                  <td>{row.createdBy || '-'}</td>
                </tr>
              ))}
            </tbody>
      </table>
    </div>
  );
}

function DataTable({ title, rows }: { title: string; rows: any[] }) {
  const [visibleLimit, setVisibleLimit] = useState(100);
  useEffect(() => setVisibleLimit(100), [rows]);
  const columns = useMemo(() => {
    const first = rows[0] || {};
    return Object.keys(first).slice(0, 8);
  }, [rows]);
  return (
    <div className="ms-card">
      <h3>{title}</h3>
      {!rows.length ? <div className="ms-empty">暂无数据</div> : (
        <div className="ms-table-wrap ms-table-rows-20">
          <table className="ms-table">
            <thead><tr>{columns.map((col) => <th key={col}>{col}</th>)}</tr></thead>
            <tbody>
              {rows.slice(0, visibleLimit).map((row, idx) => <tr key={idx}>{columns.map((col) => <td key={col}>{String(row[col] ?? '-')}</td>)}</tr>)}
            </tbody>
          </table>
        </div>
      )}
      {rows.length > visibleLimit && <TableMoreButton onClick={() => setVisibleLimit((value) => value + 100)} />}
    </div>
  );
}
