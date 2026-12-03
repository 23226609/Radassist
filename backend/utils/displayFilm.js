// A full-size DICOM becomes a multi-megabyte PNG. The examination page and
// the Word/PDF report only need a film that fits on screen.

const { PNG } = require('pngjs');
const jpeg = require('jpeg-js');

const MAX_EDGE = 1600;
const JPEG_QUALITY = 82;

function isPng(buffer) {
  return buffer && buffer.length > 8 && buffer[0] === 0x89 && buffer.toString('ascii', 1, 4) === 'PNG';
}

function isJpeg(buffer) {
  return buffer && buffer.length > 3 && buffer[0] === 0xff && buffer[1] === 0xd8;
}

function fittedSize(cols, rows) {
  const edge = Math.max(cols, rows);
  if (!edge || edge <= MAX_EDGE) {
    return { cols, rows, rowScale: 1, colScale: 1 };
  }
  const scale = MAX_EDGE / edge;
  const outCols = Math.max(1, Math.round(cols * scale));
  const outRows = Math.max(1, Math.round(rows * scale));
  return {
    cols: outCols,
    rows: outRows,
    rowScale: rows / outRows,
    colScale: cols / outCols,
  };
}

function sampleRGBA(src, sw, sh, dw, dh) {
  const out = Buffer.alloc(dw * dh * 4);
  for (let y = 0; y < dh; y += 1) {
    const fy = Math.min(sh - 1, Math.max(0, ((y + 0.5) * sh) / dh - 0.5));
    const y0 = Math.floor(fy);
    const y1 = Math.min(sh - 1, y0 + 1);
    const ty = fy - y0;
    const row0 = y0 * sw;
    const row1 = y1 * sw;
    const dstRow = y * dw;
    for (let x = 0; x < dw; x += 1) {
      const fx = Math.min(sw - 1, Math.max(0, ((x + 0.5) * sw) / dw - 0.5));
      const x0 = Math.floor(fx);
      const x1 = Math.min(sw - 1, x0 + 1);
      const tx = fx - x0;
      const i00 = (row0 + x0) * 4;
      const i10 = (row0 + x1) * 4;
      const i01 = (row1 + x0) * 4;
      const i11 = (row1 + x1) * 4;
      const d = (dstRow + x) * 4;
      for (let c = 0; c < 3; c += 1) {
        const top = src[i00 + c] + (src[i10 + c] - src[i00 + c]) * tx;
        const bot = src[i01 + c] + (src[i11 + c] - src[i01 + c]) * tx;
        out[d + c] = Math.round(top + (bot - top) * ty);
      }
      out[d + 3] = 255;
    }
  }
  return out;
}

function encodeJpeg(rgba, width, height) {
  const data = rgba instanceof Uint8Array && rgba.byteOffset === 0
    ? rgba
    : Uint8Array.from(rgba);
  const encoded = jpeg.encode({ data, width, height }, JPEG_QUALITY);
  return Buffer.from(encoded.data);
}

function shrinkForDisplay(buffer, contentType = '') {
  const png = isPng(buffer);
  const jpg = isJpeg(buffer);
  if (!png && !jpg) {
    return {
      buffer,
      contentType: contentType || 'application/octet-stream',
      rowScale: 1,
      colScale: 1,
      shrunk: false,
    };
  }
  const image = png
    ? PNG.sync.read(buffer)
    : jpeg.decode(buffer, { useTArray: true, formatAsRGBA: true });
  const fit = fittedSize(image.width, image.height);
  const rgba = fit.cols === image.width && fit.rows === image.height
    ? image.data
    : sampleRGBA(image.data, image.width, image.height, fit.cols, fit.rows);
  const encoded = encodeJpeg(rgba, fit.cols, fit.rows);
  const smaller = encoded.length + (80 * 1024) < buffer.length;
  const resized = fit.rowScale !== 1 || fit.colScale !== 1;
  if (!smaller && !resized) {
    return {
      buffer,
      contentType: jpg ? 'image/jpeg' : (contentType || 'image/png'),
      rowScale: 1,
      colScale: 1,
      shrunk: false,
      width: image.width,
      height: image.height,
    };
  }
  return {
    buffer: encoded,
    contentType: 'image/jpeg',
    rowScale: fit.rowScale,
    colScale: fit.colScale,
    shrunk: true,
    width: fit.cols,
    height: fit.rows,
  };
}

module.exports = { shrinkForDisplay, fittedSize };
