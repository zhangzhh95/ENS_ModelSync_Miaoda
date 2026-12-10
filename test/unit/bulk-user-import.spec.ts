import { normalizeEnterpriseUserName, parseBulkUserNames } from '../../client/src/pages/ModelSync/bulkUserImport';

describe('bulk user import helpers', () => {
  test('parses pasted names from common spreadsheet delimiters and removes duplicates', () => {
    expect(parseBulkUserNames('张三\n李四，王五;张三\t赵六')).toEqual(['张三', '李四', '王五', '赵六']);
  });

  test('keeps spaces inside a display name and ignores blank entries', () => {
    expect(parseBulkUserNames(' Alice Chen \n\n Bob Li ')).toEqual(['Alice Chen', 'Bob Li']);
  });

  test('normalizes names for exact enterprise-directory matching', () => {
    expect(normalizeEnterpriseUserName(' Alice Chen ')).toBe('alice chen');
  });
});
