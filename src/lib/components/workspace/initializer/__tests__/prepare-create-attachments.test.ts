import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ContextItem } from '$lib/components/chat/input/context-api';
import { store as appStore } from '$store/renderer/store';
import { startRootStoreLifecycle } from '$store/renderer/root-store-lifecycle';
import { admitLegacyPrincipal } from '../../../../../test/fixtures/principal-state';
import {
  abortPreparedCreateAttachments,
  MAX_CREATE_INLINE_BYTES,
  prepareWorkspaceCreateAttachments,
  type PrepareCreateAttachmentsDeps,
} from '../prepare-create-attachments';

function fileItem(overrides: Partial<ContextItem> = {}): ContextItem {
  return {
    id: 'file-1',
    type: 'file',
    label: 'notes.txt',
    sourcePath: '/Users/dev/notes.txt',
    attachmentMimeType: 'text/plain',
    ...overrides,
  };
}

function imageItem(overrides: Partial<ContextItem> = {}): ContextItem {
  return {
    id: 'img-1',
    type: 'file',
    label: 'shot.png',
    placementFileName: 'shot.png',
    imageData: btoa('fake-png-bytes'),
    imageMimeType: 'image/png',
    ...overrides,
  };
}

function makeDeps(
  overrides: Partial<PrepareCreateAttachmentsDeps> = {},
): PrepareCreateAttachmentsDeps {
  return {
    canUseHostFilePaths: vi.fn(() => true),
    beginUpload: vi.fn(async () => ({ uploadId: 'upload-1', maxChunkBytes: 16 * 1024 * 1024 })),
    sendChunk: vi.fn(async () => ({ uploadId: 'upload-1', seq: 0, receivedBytes: 1 })),
    abortUpload: vi.fn(async () => ({ uploadId: 'upload-1', aborted: true })),
    readFileBase64: vi.fn(async () => btoa('remote-file-body')),
    readFileChunkBase64: vi.fn(async () => ({ content: btoa('chunk'), bytesRead: 5, size: 16 })),
    hashFileSha256: vi.fn(async () => 'a'.repeat(64)),
    ...overrides,
  };
}

describe('prepareWorkspaceCreateAttachments', () => {
  it('uses sourcePath for local files and inline data for images with zero extra RPCs', async () => {
    const deps = makeDeps({ canUseHostFilePaths: () => true });
    const attachments = await prepareWorkspaceCreateAttachments(
      [fileItem(), imageItem()],
      () => true,
      deps,
    );

    expect(attachments).toEqual([
      {
        kind: 'file',
        fileName: 'notes.txt',
        mimeType: 'text/plain',
        sourcePath: '/Users/dev/notes.txt',
      },
      {
        kind: 'image',
        fileName: 'shot.png',
        mimeType: 'image/png',
        data: btoa('fake-png-bytes'),
      },
    ]);
    expect(deps.beginUpload).not.toHaveBeenCalled();
    expect(deps.readFileBase64).not.toHaveBeenCalled();
  });

  it('inlines small files as base64 data on remote backends / orchestrators with zero extra RPCs', async () => {
    const deps = makeDeps({ canUseHostFilePaths: () => false });
    const attachments = await prepareWorkspaceCreateAttachments(
      [fileItem(), imageItem()],
      () => true,
      deps,
    );

    expect(attachments).toEqual([
      {
        kind: 'file',
        fileName: 'notes.txt',
        mimeType: 'text/plain',
        data: btoa('remote-file-body'),
      },
      {
        kind: 'image',
        fileName: 'shot.png',
        mimeType: 'image/png',
        data: btoa('fake-png-bytes'),
      },
    ]);
    expect(deps.beginUpload).not.toHaveBeenCalled();
    expect(deps.readFileBase64).toHaveBeenCalledWith('/Users/dev/notes.txt');
  });

  it('pre-uploads oversized remote files via workspace-create uploadId before workspace.create', async () => {
    const oversized = MAX_CREATE_INLINE_BYTES + 1024;
    const deps = makeDeps({
      canUseHostFilePaths: () => false,
      readFileChunkBase64: vi.fn(async (_path, _offset, _length) => ({
        content: btoa('chunk-bytes'),
        bytesRead: 11,
        size: oversized,
      })),
    });

    const attachments = await prepareWorkspaceCreateAttachments([fileItem()], () => true, deps);

    expect(deps.beginUpload).toHaveBeenCalledWith('notes.txt', oversized, 'a'.repeat(64), {
      mimeType: 'text/plain',
    });
    expect(deps.sendChunk).toHaveBeenCalledTimes(2);
    expect(attachments).toEqual([
      {
        kind: 'file',
        fileName: 'notes.txt',
        mimeType: 'text/plain',
        uploadId: 'upload-1',
      },
    ]);
  });

  it('aborts already-opened uploads when a later attachment fails preparation', async () => {
    const oversized = MAX_CREATE_INLINE_BYTES + 1024;
    const deps = makeDeps({
      canUseHostFilePaths: () => false,
      readFileChunkBase64: vi.fn(async (path) => {
        if (path === '/bad/path') throw new Error('ENOENT');
        return { content: btoa('chunk'), bytesRead: 5, size: oversized };
      }),
    });

    await expect(
      prepareWorkspaceCreateAttachments(
        [
          fileItem({ sourcePath: '/good/big.bin', label: 'big.bin' }),
          fileItem({ id: 'file-2', sourcePath: '/bad/path', label: 'missing.bin' }),
        ],
        () => true,
        deps,
      ),
    ).rejects.toThrow('ENOENT');

    expect(deps.abortUpload).toHaveBeenCalledWith('upload-1');
  });

  it('never sends sourcePath to a locally running orchestrator backend', async () => {
    const dispose = startRootStoreLifecycle(appStore, { startSagas: () => [] });
    try {
      admitLegacyPrincipal('owner', { workspaceCreateAtomic: 1 }, 'orchestrator');
      const readFileChunkBase64 = vi.fn(async () => ({
        content: 'aGVsbG8=',
        bytesRead: 5,
        size: 5,
      }));
      const readFileBase64 = vi.fn(async () => 'aGVsbG8=');
      const result = await prepareWorkspaceCreateAttachments([fileItem()], () => true, {
        readFileChunkBase64,
        readFileBase64,
      });

      expect(result).toEqual([
        {
          kind: 'file',
          fileName: 'notes.txt',
          mimeType: 'text/plain',
          data: 'aGVsbG8=',
        },
      ]);
      expect(readFileBase64).toHaveBeenCalledWith('/Users/dev/notes.txt');
    } finally {
      dispose();
    }
  });

  it('uses sourcePath by default against a local non-orchestrator backend', async () => {
    const dispose = startRootStoreLifecycle(appStore, { startSagas: () => [] });
    try {
      admitLegacyPrincipal('owner', { workspaceCreateAtomic: 1 }, 'regular');
      const readFileBase64 = vi.fn(async () => 'aGVsbG8=');
      const result = await prepareWorkspaceCreateAttachments([fileItem()], () => true, {
        readFileBase64,
      });

      expect(result).toEqual([
        {
          kind: 'file',
          fileName: 'notes.txt',
          mimeType: 'text/plain',
          sourcePath: '/Users/dev/notes.txt',
        },
      ]);
      expect(readFileBase64).not.toHaveBeenCalled();
    } finally {
      dispose();
    }
  });

  it('abortPreparedCreateAttachments aborts every uploadId and ignores inline/sourcePath entries', async () => {
    const abortUpload = vi.fn(async (uploadId: string) => ({ uploadId, aborted: true }));
    await abortPreparedCreateAttachments(
      [
        { kind: 'file', fileName: 'a.txt', sourcePath: '/a.txt' },
        { kind: 'file', fileName: 'b.bin', uploadId: 'up-1' },
        { kind: 'image', fileName: 'c.png', uploadId: 'up-2' },
      ],
      abortUpload,
    );
    expect(abortUpload).toHaveBeenCalledTimes(2);
    expect(abortUpload).toHaveBeenNthCalledWith(1, 'up-1');
    expect(abortUpload).toHaveBeenNthCalledWith(2, 'up-2');
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});
