import { MODEL_NUMBER_RE, parseModelNumberPrefix, SUBSYSTEM_CODE_RE } from '../../shared/model-number';

describe('model number format', () => {
  it('keeps existing three-character subsystem codes valid', () => {
    expect(SUBSYSTEM_CODE_RE.test('A01')).toBe(true);
    expect(parseModelNumberPrefix('HH170-HMPFC-P0001.prt')).toEqual(expect.objectContaining({
      projectCode: 'HH170',
      systemCode: 'HM',
      subsystemCode: 'PFC',
      modelTypeCode: 'P',
      serial: 1,
    }));
  });

  it('parses four-character subsystem codes without changing the two-character system code', () => {
    expect(SUBSYSTEM_CODE_RE.test('ABCD')).toBe(true);
    expect(parseModelNumberPrefix('HH170-HMABCD-A0123.prt')).toEqual(expect.objectContaining({
      projectCode: 'HH170',
      systemCode: 'HM',
      subsystemCode: 'ABCD',
      modelTypeCode: 'A',
      serial: 123,
    }));
    expect(MODEL_NUMBER_RE.test('HH170-HMA01B-S9999_description.prt')).toBe(true);
  });

  it('rejects subsystem codes outside the supported length and character set', () => {
    expect(SUBSYSTEM_CODE_RE.test('AB')).toBe(false);
    expect(SUBSYSTEM_CODE_RE.test('ABCDE')).toBe(false);
    expect(SUBSYSTEM_CODE_RE.test('A-01')).toBe(false);
    expect(parseModelNumberPrefix('HH170-HMABCDE-P0001.prt')).toBeNull();
  });
});
