export const SUBSYSTEM_CODE_RE = /^[A-Z0-9]{3,4}$/;

// System codes are always two letters. Keeping that boundary explicit avoids
// ambiguous parsing when subsystem codes can contain either three or four characters.
export const MODEL_NUMBER_RE = /^([A-Z0-9]+)-([A-Z]{2})([A-Z0-9]{3,4})-([APS])(\d{4})(?!\d)/;

export type ParsedModelNumber = {
  drawingNo: string;
  projectCode: string;
  systemCode: string;
  subsystemCode: string;
  modelTypeCode: 'A' | 'P' | 'S';
  serial: number;
};

export function parseModelNumberPrefix(value: unknown): ParsedModelNumber | null {
  const match = MODEL_NUMBER_RE.exec(String(value || '').trim());
  if (!match) return null;
  return {
    drawingNo: match[0],
    projectCode: match[1],
    systemCode: match[2],
    subsystemCode: match[3],
    modelTypeCode: match[4] as ParsedModelNumber['modelTypeCode'],
    serial: Number(match[5]),
  };
}
