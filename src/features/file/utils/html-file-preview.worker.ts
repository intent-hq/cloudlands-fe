import { previewDocument } from './html-file-preview-document';

self.onmessage = ({ data }: MessageEvent<string>) => {
  self.postMessage(previewDocument(data));
};
