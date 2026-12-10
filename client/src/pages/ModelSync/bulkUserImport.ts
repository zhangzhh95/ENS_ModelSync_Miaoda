export function parseBulkUserNames(value: string): string[] {
  const names = String(value || '')
    .split(/[\r\n,，;；\t]+/)
    .map((name) => name.trim())
    .filter(Boolean);

  return Array.from(new Map(names.map((name) => [name.toLocaleLowerCase('zh-CN'), name])).values());
}

export function normalizeEnterpriseUserName(value: string): string {
  return String(value || '').trim().toLocaleLowerCase('zh-CN');
}
