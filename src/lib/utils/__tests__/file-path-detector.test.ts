import { describe, it, expect } from 'vitest';
import { isFilePath, extractFilePath, parseDetectedFilePath } from '../file-path-detector';

describe('file-path-detector', () => {
  describe('isFilePath', () => {
    it('should detect simple file paths', () => {
      expect(isFilePath('src/components/Button.tsx')).toBe(true);
      expect(isFilePath('package.json')).toBe(true);
      expect(isFilePath('README.md')).toBe(true);
    });

    it('should detect relative paths', () => {
      expect(isFilePath('./src/index.ts')).toBe(true);
      expect(isFilePath('../parent/file.js')).toBe(true);
    });

    it('should detect absolute paths', () => {
      expect(isFilePath('/absolute/path/file.py')).toBe(true);
    });

    it('should detect deeply nested paths', () => {
      expect(isFilePath('typescript/apps/app/app/lib/agents/prompts/query.ts')).toBe(true);
    });

    it('should detect paths with underscores and hyphens', () => {
      expect(isFilePath('src/my_module/some-file.tsx')).toBe(true);
      expect(isFilePath('components/Button-Primary.svelte')).toBe(true);
    });

    it('should reject URLs', () => {
      expect(isFilePath('https://example.com')).toBe(false);
      expect(isFilePath('http://localhost:3000')).toBe(false);
      expect(isFilePath('ftp://files.example.com')).toBe(false);
    });

    it('should reject other non-file patterns', () => {
      expect(isFilePath('mailto:test@example.com')).toBe(false);
      expect(isFilePath('#anchor-link')).toBe(false);
      expect(isFilePath('$VARIABLE')).toBe(false);
    });

    it('should reject short strings', () => {
      expect(isFilePath('a')).toBe(false);
      expect(isFilePath('ab')).toBe(false);
    });

    it('should reject strings without valid extensions', () => {
      expect(isFilePath('src/file.xyz')).toBe(false);
      expect(isFilePath('just-text')).toBe(false);
    });
  });

  describe('extractFilePath', () => {
    it('should extract file paths with File: prefix', () => {
      expect(extractFilePath('File: src/components/Button.tsx')).toBe('src/components/Button.tsx');
      expect(extractFilePath('File:path/to/file.ts')).toBe('path/to/file.ts');
    });

    it('should extract file paths without prefix', () => {
      expect(extractFilePath('src/components/Button.tsx')).toBe('src/components/Button.tsx');
    });

    it('should return null for non-file-paths', () => {
      expect(extractFilePath('hello world')).toBe(null);
      expect(extractFilePath('https://example.com')).toBe(null);
    });

    it('should handle the screenshot example', () => {
      expect(extractFilePath('typescript/apps/app/app/lib/agents/prompts/query.ts')).toBe(
        'typescript/apps/app/app/lib/agents/prompts/query.ts',
      );
    });

    it('detects file paths with trailing line and column suffixes', () => {
      const target =
        'packages/cloudlands-fe/src/store/renderer/slices/workspace-navigation/sagas/workspace-navigation-tab-saga.ts:100';
      expect(isFilePath(target)).toBe(true);
      expect(extractFilePath(target)).toBe(target);
      expect(parseDetectedFilePath(target)).toEqual({
        raw: target,
        path: 'packages/cloudlands-fe/src/store/renderer/slices/workspace-navigation/sagas/workspace-navigation-tab-saga.ts',
        line: 100,
      });

      expect(parseDetectedFilePath('src/app.ts:10:5')).toEqual({
        raw: 'src/app.ts:10:5',
        path: 'src/app.ts',
        line: 10,
        column: 5,
      });
      expect(parseDetectedFilePath('src/app.ts#L42')).toEqual({
        raw: 'src/app.ts#L42',
        path: 'src/app.ts',
        line: 42,
      });
      expect(parseDetectedFilePath('src/app.ts#L42-L50')).toEqual({
        raw: 'src/app.ts#L42-L50',
        path: 'src/app.ts',
        line: 42,
      });
      expect(parseDetectedFilePath('File: src/app.ts:100')).toEqual({
        raw: 'src/app.ts:100',
        path: 'src/app.ts',
        line: 100,
      });
    });

    it('rejects non-file strings with colons or numeric suffixes', () => {
      expect(isFilePath('http://localhost:3000/src/app.ts:10')).toBe(false);
      expect(isFilePath('File: https://example.com/app.ts:10')).toBe(false);
      expect(isFilePath('localhost:3000')).toBe(false);
      expect(isFilePath('12:34')).toBe(false);
      expect(isFilePath('v2.430.0')).toBe(false);
      expect(isFilePath('src/file.xyz:100')).toBe(false);
      expect(parseDetectedFilePath('localhost:3000')).toBeNull();
    });
  });
});
