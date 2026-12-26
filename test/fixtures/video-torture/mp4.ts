const FPS = 10;
export const TORTURE_SECONDS = 60;

const u16 = (...values: number[]) => {
  const bytes = Buffer.alloc(values.length * 2);
  values.forEach((value, index) => bytes.writeUInt16BE(value, index * 2));
  return bytes;
};
const u32 = (...values: number[]) => {
  const bytes = Buffer.alloc(values.length * 4);
  values.forEach((value, index) => bytes.writeUInt32BE(value, index * 4));
  return bytes;
};
const box = (type: string, ...parts: Buffer[]) => {
  const body = Buffer.concat(parts);
  return Buffer.concat([u32(body.length + 8), Buffer.from(type, 'latin1'), body]);
};
const MATRIX = u32(0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000);

/**
 * A playable H.264 MP4 of an exact size: each second repeats its keyframe,
 * padded with a filler NAL, so a decoded frame identifies its timestamp.
 */
export function buildTortureMp4(options: {
  avcC: Buffer;
  frames: Buffer[];
  totalBytes: number;
  moovAtEnd: boolean;
}): Buffer {
  const { avcC, frames, totalBytes, moovAtEnd } = options;
  const samples = TORTURE_SECONDS * FPS;
  const sampleBytes = Math.floor(totalBytes / samples);
  const padded = frames.map((frame) => {
    const filler = Buffer.alloc(sampleBytes - frame.length, 0xff);
    filler.writeUInt32BE(filler.length - 4, 0);
    filler[4] = 0x0c;
    filler[filler.length - 1] = 0x80;
    return Buffer.concat([frame, filler]);
  });
  const ftyp = box('ftyp', Buffer.from('isom'), u32(0), Buffer.from('isomavc1'));
  const mdat = box(
    'mdat',
    ...Array.from({ length: samples }, (_, i) => padded[Math.floor(i / FPS)]),
  );
  const buildMoov = (dataOffset: number) =>
    box(
      'moov',
      box(
        'mvhd',
        u32(0, 0, 0, FPS, samples, 0x10000),
        u16(0x100, 0),
        u32(0, 0),
        MATRIX,
        u32(0, 0, 0, 0, 0, 0, 2),
      ),
      box(
        'trak',
        box(
          'tkhd',
          u32(3, 0, 0, 1, 0, samples, 0, 0),
          u16(0, 0, 0, 0),
          MATRIX,
          u32(384 << 16, 216 << 16),
        ),
        box(
          'mdia',
          box('mdhd', u32(0, 0, 0, FPS, samples), u16(0x55c4, 0)),
          box('hdlr', u32(0, 0), Buffer.from('vide'), u32(0, 0, 0), Buffer.from([0])),
          box(
            'minf',
            box('vmhd', u32(1, 0, 0)),
            box('dinf', box('dref', u32(0, 1), box('url ', u32(1)))),
            box(
              'stbl',
              box(
                'stsd',
                u32(0, 1),
                box(
                  'avc1',
                  u16(0, 0, 0, 1),
                  Buffer.alloc(16),
                  u16(384, 216),
                  u32(0x480000, 0x480000, 0),
                  u16(1),
                  Buffer.alloc(32),
                  u16(24, 0xffff),
                  box('avcC', avcC),
                ),
              ),
              box('stts', u32(0, 1, samples, 1)),
              box('stsc', u32(0, 1, 1, 1, 1)),
              box('stsz', u32(0, sampleBytes, samples)),
              box(
                'stco',
                u32(
                  0,
                  samples,
                  ...Array.from({ length: samples }, (_, i) => dataOffset + i * sampleBytes),
                ),
              ),
            ),
          ),
        ),
      ),
    );
  if (moovAtEnd) return Buffer.concat([ftyp, mdat, buildMoov(ftyp.length + 8)]);
  const moovBytes = buildMoov(0).length;
  return Buffer.concat([ftyp, buildMoov(ftyp.length + moovBytes + 8), mdat]);
}
