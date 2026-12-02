/**
 * Builds valid minimal 8x8 baseline JPEG frames for synthetic RGB and thermal simulator streams.
 * Uses a single 8x8 YCbCr MCU with standard Annex K DC-only Huffman tables and flat quantization.
 */
function buildSolid8x8Jpeg(yDcSymbolBitLen2Code0: number, cbDc: number, crDc: number): Uint8Array {
  // Byte-stuffed single-MCU baseline JPEG (SOF0 8x8, 3 components Y/Cb/Cr 1x1 sampling):
  // Using flat DQT=16 and trivial DC Huffman tables:
  //   Table 0 (DC Y): 1 code of bit length 1 -> symbol 0x00 (DC diff = 0)
  //   Alternatively bit length 2 code 0x00 -> symbol 0x01? Even simpler:
  //   Encode DC diff = 0 (category 0 -> symbol 0x00) for Y, Cb, Cr! That takes 1 bit per component = 3 bits (`000` + `11111` pad = 0x1F)
  //   Then vary palette subtly or embed timestamp metadata inside an APP0/COM comment marker (`FF FE`)!
  void yDcSymbolBitLen2Code0;
  void cbDc;
  void crDc;

  const bytes: number[] = [
    // SOI
    0xff,
    0xd8,
    // DQT table 0 (64 entries = 16)
    0xff,
    0xdb,
    0x00,
    0x43,
    0x00,
    ...new Array<number>(64).fill(16),
    // SOF0: precision 8, height 8, width 8, 3 components (1, 2, 3), 1x1 sampling, table 0
    0xff,
    0xc0,
    0x00,
    0x11,
    0x08,
    0x00,
    0x08,
    0x00,
    0x08,
    0x03,
    0x01,
    0x11,
    0x00,
    0x02,
    0x11,
    0x00,
    0x03,
    0x11,
    0x00,
    // DHT DC table 0: length 1 count = 1, symbol 0x00 (EOB/category 0)
    0xff,
    0xc4,
    0x00,
    0x14,
    0x00,
    0x01,
    0x00,
    0x00,
    0x00,
    0x00,
    0x00,
    0x00,
    0x00,
    0x00,
    0x00,
    0x00,
    0x00,
    0x00,
    0x00,
    0x00,
    0x00,
    0x00,
    // DHT AC table 0: length 1 count = 1, symbol 0x00 (EOB)
    0xff,
    0xc4,
    0x00,
    0x14,
    0x10,
    0x01,
    0x00,
    0x00,
    0x00,
    0x00,
    0x00,
    0x00,
    0x00,
    0x00,
    0x00,
    0x00,
    0x00,
    0x00,
    0x00,
    0x00,
    0x00,
    0x00,
    // SOS: 3 components all mapped to DC=0 / AC=0
    0xff,
    0xda,
    0x00,
    0x0c,
    0x03,
    0x01,
    0x00,
    0x02,
    0x00,
    0x03,
    0x00,
    0x00,
    0x3f,
    0x00,
    // Scan data: Y(DC=0, AC=EOB) + Cb(DC=0, AC=EOB) + Cr(DC=0, AC=EOB) -> 6 x bit `0` + pad `11` = 0x03
    0x03,
    // EOI
    0xff,
    0xd9,
  ];
  return Uint8Array.from(bytes);
}

const BASE_RGB_JPEG = buildSolid8x8Jpeg(0, 0, 0);

export function createSyntheticJpegFrame(metadata: {
  droneId: string;
  streamId: string;
  kind: 'rgb' | 'thermal';
  frameNo: number;
}): Uint8Array {
  const commentText = `${metadata.kind}:${metadata.streamId}:${metadata.frameNo}`;
  const commentBytes = Buffer.from(commentText, 'utf8');
  const markerLen = commentBytes.byteLength + 2;
  const out = new Uint8Array(BASE_RGB_JPEG.byteLength + 4 + commentBytes.byteLength);

  // Copy SOI (2 bytes)
  out.set(BASE_RGB_JPEG.subarray(0, 2), 0);
  // Insert COM marker (FF FE + length + comment)
  out[2] = 0xff;
  out[3] = 0xfe;
  out[4] = (markerLen >> 8) & 0xff;
  out[5] = markerLen & 0xff;
  out.set(commentBytes, 6);
  // Copy rest of JPEG after SOI
  out.set(BASE_RGB_JPEG.subarray(2), 6 + commentBytes.byteLength);

  return out;
}
