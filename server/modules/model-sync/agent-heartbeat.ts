export const AGENT_LAST_ACTION_MAX_LENGTH = 128;

export function normalizeAgentLastAction(value: unknown): string {
  const text = String(value || 'idle').trim() || 'idle';
  if (text.length <= AGENT_LAST_ACTION_MAX_LENGTH) return text;

  const verboseMarker = ';version=';
  const capabilitiesMarker = ';capabilities=';
  const versionIndex = text.indexOf(verboseMarker);
  const capabilitiesIndex = text.indexOf(capabilitiesMarker, versionIndex + verboseMarker.length);
  if (versionIndex >= 0 && capabilitiesIndex > versionIndex) {
    const action = text.slice(0, versionIndex);
    const version = text.slice(versionIndex + verboseMarker.length, capabilitiesIndex);
    const capabilities = text.slice(capabilitiesIndex + capabilitiesMarker.length);
    const suffix = `;v=${version};caps=${capabilities}`;
    if (suffix.length >= AGENT_LAST_ACTION_MAX_LENGTH) {
      return suffix.slice(-AGENT_LAST_ACTION_MAX_LENGTH);
    }
    return `${action.slice(0, AGENT_LAST_ACTION_MAX_LENGTH - suffix.length)}${suffix}`;
  }

  return text.slice(0, AGENT_LAST_ACTION_MAX_LENGTH);
}
