import type { PrintWorkspaceTarget } from '../services/print-workspace-file';
import {
  extractPrintableMarkdownHtml,
  isPrintableFilePath,
  isPrintableImagePath,
  isSvgPath,
} from '../services/print-workspace-file';

interface FileTabPrintContext {
  workspaceId: string;
  filePath: string | undefined;
  assetId: string | undefined;
  assetDownloadName: string;
  gitRootId: string | undefined;
  rootRelativePath: string | null;
  skillName: string | undefined;
  repoPath: string | null;
  workspaceFilePath: string | null;
  workspaceMediaPath: string | null;
  resolvedWorkspaceMediaPath: string | null;
  workspaceMediaUrl: string | null;
  rootMediaUrl: string | null;
  rootMediaError: string | null;
  isPdfPath: boolean;
  isAllowlistedMediaPath: boolean;
  isMarkdownFile: boolean;
  isHtmlFile: boolean;
  isPreviewing: boolean;
  isFileBinary: boolean;
  isOutsideWorkspace: boolean;
  fileLoading: boolean;
  fileContent: string | null;
  fileError: string | null;
  fileHomeError: unknown;
  htmlPreviewDocument: string | null;
  fallbackFileName: string;
}

interface FileTabPrintState {
  canPrint: boolean;
  printReady: boolean;
  fileName: string;
}

export function resolveFileTabPrintState(ctx: FileTabPrintContext): FileTabPrintState {
  const fileName = ctx.assetId
    ? ctx.assetDownloadName
    : ctx.filePath?.split('/').pop() || ctx.fallbackFileName;

  const hasSource = Boolean(
    (ctx.assetId && ctx.workspaceId) ||
    (ctx.gitRootId && ctx.rootRelativePath && ctx.workspaceId) ||
    ctx.skillName ||
    (ctx.workspaceFilePath && ctx.workspaceId),
  );

  const canPrint =
    isPrintableFilePath(ctx.filePath, {
      isBinary: ctx.isFileBinary,
      isOutsideWorkspace: ctx.isOutsideWorkspace,
    }) &&
    hasSource &&
    !ctx.fileError &&
    !ctx.fileHomeError &&
    !ctx.rootMediaError;

  const isRasterImage = isPrintableImagePath(ctx.filePath);
  const printReady = ctx.isPdfPath
    ? Boolean(ctx.assetId || (ctx.gitRootId && ctx.rootRelativePath) || ctx.workspaceMediaPath)
    : ctx.gitRootId && ctx.isAllowlistedMediaPath
      ? Boolean(ctx.rootMediaUrl)
      : ctx.isAllowlistedMediaPath
        ? ctx.assetId
          ? true
          : ctx.resolvedWorkspaceMediaPath === ctx.workspaceFilePath
        : isRasterImage
          ? !ctx.fileLoading &&
            Boolean(ctx.assetId || (ctx.gitRootId && ctx.rootRelativePath) || ctx.workspaceFilePath)
          : !ctx.fileLoading && ctx.fileContent !== null;

  return { canPrint, printReady, fileName };
}

export function buildFileTabPrintTarget(
  ctx: FileTabPrintContext,
  markdownPreviewEl?: HTMLElement | null,
): PrintWorkspaceTarget | null {
  const { canPrint, printReady, fileName } = resolveFileTabPrintState(ctx);
  if (!canPrint || !printReady) return null;

  if (ctx.isPdfPath) {
    const pdfPath = ctx.assetId
      ? ctx.assetId
      : ctx.gitRootId && ctx.rootRelativePath
        ? ctx.rootRelativePath
        : ctx.workspaceMediaPath;
    if (!pdfPath) return null;
    return {
      kind: 'pdf',
      workspaceId: ctx.workspaceId,
      path: pdfPath,
      ...(ctx.assetId ? { assetId: ctx.assetId } : {}),
      ...(ctx.gitRootId ? { gitRootId: ctx.gitRootId } : {}),
      fileName,
    };
  }

  if (isPrintableImagePath(ctx.filePath) || isSvgPath(ctx.filePath)) {
    const imagePath = ctx.assetId
      ? undefined
      : ctx.gitRootId && ctx.rootRelativePath
        ? ctx.rootRelativePath
        : (ctx.workspaceFilePath ?? undefined);
    return {
      kind: 'image',
      workspaceId: ctx.workspaceId,
      ...(imagePath ? { path: imagePath } : {}),
      root: ctx.gitRootId ? null : ctx.repoPath,
      ...(ctx.assetId ? { assetId: ctx.assetId } : {}),
      ...(ctx.gitRootId ? { gitRootId: ctx.gitRootId } : {}),
      fileName,
      fallbackUrl: ctx.gitRootId ? ctx.rootMediaUrl : ctx.workspaceMediaUrl,
      svgContent: isSvgPath(ctx.filePath) ? ctx.fileContent : null,
    };
  }

  if (ctx.isMarkdownFile && ctx.isPreviewing) {
    const renderedHtml = extractPrintableMarkdownHtml(markdownPreviewEl);
    if (renderedHtml) {
      return {
        kind: 'html',
        html: renderedHtml,
        workspaceId: ctx.workspaceId,
        isTrustedMarkdown: true,
        fallbackText: ctx.fileContent ?? '',
        fileName,
      };
    }
  }

  if (ctx.isHtmlFile && ctx.isPreviewing && ctx.htmlPreviewDocument != null) {
    return {
      kind: 'html',
      html: ctx.htmlPreviewDocument,
      fallbackText: ctx.fileContent ?? '',
      fileName,
    };
  }

  return {
    kind: 'text',
    content: ctx.fileContent ?? '',
    fileName,
  };
}
