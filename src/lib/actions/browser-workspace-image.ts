import {
  browserWorkspaceImageReadsEnabled,
  browserWorkspaceImageSource,
  readImageBlob,
} from '$features/file/services/read-image';

interface Options {
  source: string;
  canLoad?: () => boolean;
  onError?: () => void;
}

/** Whether a web renderer reads this source over the daemon (its native load fails). */
export function browserReadsWorkspaceImage(source: string): boolean {
  return browserWorkspaceImageReadsEnabled() && browserWorkspaceImageSource(source) !== null;
}

/** Keep src canonical; a disposable srcset supplies decoded bytes in web renderers. */
export function browserWorkspaceImage(image: HTMLImageElement, input: string | Options) {
  let controller: AbortController | undefined;
  let objectUrl: string | undefined;
  let handling = false;

  function destroy() {
    controller?.abort();
    controller = undefined;
    if (objectUrl) {
      if (image.getAttribute('srcset') === `${objectUrl} 1x`) image.removeAttribute('srcset');
      URL.revokeObjectURL(objectUrl);
      objectUrl = undefined;
    }
    handling = false;
  }

  function update(value: string | Options) {
    destroy();
    const options: Options = typeof value === 'string' ? { source: value } : value;
    if (
      !browserWorkspaceImageReadsEnabled() ||
      !browserWorkspaceImageSource(options.source) ||
      options.canLoad?.() === false
    )
      return;
    const load = (controller = new AbortController());
    handling = true;
    const check = () => {
      load.signal.throwIfAborted();
      if (image.getAttribute('src') !== options.source || options.canLoad?.() === false) {
        load.abort();
        load.signal.throwIfAborted();
      }
    };
    void readImageBlob(options.source, load.signal)
      .then(async (blob) => {
        check();
        const url = URL.createObjectURL(blob);
        objectUrl = url;
        const probe = new Image();
        probe.src = url;
        await probe.decode();
        check();
        image.setAttribute('srcset', `${url} 1x`);
      })
      .catch(() => {
        if (load.signal.aborted || controller !== load) return;
        if (objectUrl) {
          URL.revokeObjectURL(objectUrl);
          objectUrl = undefined;
        }
        options.onError?.();
      });
  }

  update(input);
  return {
    get handlesSource() {
      return handling;
    },
    update,
    destroy,
  };
}
