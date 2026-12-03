import { nativeTheme, type WebContents } from 'electron';
import { getWindowBackgroundColor } from '../../../shared/main/window-appearance';

const imagePreviews = new Set<WebContents>();
let watchingTheme = false;
const imageBackground = () =>
  getWindowBackgroundColor(nativeTheme.shouldUseDarkColors, process.platform, false);

const styleImageDocument = (background: string) => `(() => {
  if (!document.contentType.startsWith('image/')) return false;
  const image = document.body?.firstElementChild;
  if (!(image instanceof HTMLImageElement) || !image.naturalWidth || !image.naturalHeight) {
    return false;
  }

  const style = new CSSStyleSheet();
  style.replaceSync(\`
    body { background-color: var(--intent-preview-background) !important; }
    body > img {
      background-color: transparent !important;
      transition: none !important;
    }
  \`);
  document.documentElement.style.setProperty('--intent-preview-background', ${JSON.stringify(background)});
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, style];
  return true;
})()`;

function syncImagePreviewTheme(): void {
  const background = JSON.stringify(imageBackground());
  for (const contents of imagePreviews) {
    void contents
      .executeJavaScriptInIsolatedWorld(999, [
        {
          code: `if (document.contentType.startsWith('image/')) {
            document.documentElement.style.setProperty('--intent-preview-background', ${background});
          }`,
        },
      ])
      .catch(() => {});
  }
}

export function attachPopupImagePreview(contents: WebContents): void {
  let navigation = 0;
  contents.on('did-navigate', () => {
    navigation++;
    imagePreviews.delete(contents);
  });
  contents.on('destroyed', () => imagePreviews.delete(contents));
  contents.on('dom-ready', () => {
    const documentNavigation = navigation;
    const background = imageBackground();
    void contents
      .executeJavaScriptInIsolatedWorld(999, [{ code: styleImageDocument(background) }])
      .then((isImage) => {
        if (contents.isDestroyed() || navigation !== documentNavigation) return;
        if (isImage === true) {
          imagePreviews.add(contents);
          if (!watchingTheme) {
            nativeTheme.on('updated', syncImagePreviewTheme);
            watchingTheme = true;
          }
          if (background !== imageBackground()) syncImagePreviewTheme();
        }
        return contents.setVisualZoomLevelLimits(1, isImage === true ? 5 : 1);
      })
      .catch(() => {
        // Popup navigation or teardown can discard the renderer during setup.
      });
  });
}
