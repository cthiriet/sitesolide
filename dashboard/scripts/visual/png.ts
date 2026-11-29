/**
 * Reads a PNG as Chrome writes it and counts the pixels two of them do not
 * share, with no dependency: scripts/visual/compare.ts only needs that.
 */
import { deflateSync, inflateSync } from "node:zlib";

export type Image = { width: number; height: number; channels: number; pixels: Uint8Array };

/** A PNG as Chrome writes it: eight bits a channel, RGB or RGBA, not interlaced. */
export function decode(bytes: Uint8Array): Image {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 8;
  let width = 0;
  let height = 0;
  let channels = 0;
  const data: Uint8Array[] = [];
  while (offset < bytes.length) {
    const length = view.getUint32(offset);
    const kind = String.fromCharCode(...bytes.subarray(offset + 4, offset + 8));
    const body = bytes.subarray(offset + 8, offset + 8 + length);
    if (kind === "IHDR") {
      width = view.getUint32(offset + 8);
      height = view.getUint32(offset + 12);
      const depth = body[8]!;
      const colour = body[9]!;
      if (depth !== 8 || (colour !== 2 && colour !== 6) || body[12] !== 0) throw new Error(`unsupported PNG: depth ${depth}, colour type ${colour}, interlace ${body[12]}`);
      channels = colour === 2 ? 3 : 4;
    } else if (kind === "IDAT") data.push(body);
    offset += 12 + length;
  }
  const raw = inflateSync(Buffer.concat(data));
  const stride = width * channels;
  const pixels = new Uint8Array(stride * height);
  for (let row = 0; row < height; row++) {
    const filter = raw[row * (stride + 1)]!;
    const source = row * (stride + 1) + 1;
    const target = row * stride;
    for (let index = 0; index < stride; index++) {
      const left = index >= channels ? pixels[target + index - channels]! : 0;
      const up = row > 0 ? pixels[target + index - stride]! : 0;
      const corner = row > 0 && index >= channels ? pixels[target + index - stride - channels]! : 0;
      let predicted = 0;
      if (filter === 1) predicted = left;
      else if (filter === 2) predicted = up;
      else if (filter === 3) predicted = (left + up) >> 1;
      else if (filter === 4) {
        const estimate = left + up - corner;
        const byLeft = Math.abs(estimate - left);
        const byUp = Math.abs(estimate - up);
        const byCorner = Math.abs(estimate - corner);
        predicted = byLeft <= byUp && byLeft <= byCorner ? left : byUp <= byCorner ? up : corner;
      }
      pixels[target + index] = (raw[source + index]! + predicted) & 0xff;
    }
  }
  return { width, height, channels, pixels };
}

export type PixelDiff = { pixels: number; box: string; sizes?: string };

/** How many pixels differ, the box that holds them, and the two sizes when they are not the same. */
export function diffPixels(a: Image, b: Image): PixelDiff {
  const width = Math.min(a.width, b.width);
  const height = Math.min(a.height, b.height);
  let count = 0;
  let left = width;
  let top = height;
  let right = -1;
  let bottom = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const at = (y * a.width + x) * a.channels;
      const bt = (y * b.width + x) * b.channels;
      const same = a.pixels[at] === b.pixels[bt] && a.pixels[at + 1] === b.pixels[bt + 1] && a.pixels[at + 2] === b.pixels[bt + 2] && (a.channels === 4 ? a.pixels[at + 3]! : 255) === (b.channels === 4 ? b.pixels[bt + 3]! : 255);
      if (same) continue;
      count++;
      if (x < left) left = x;
      if (x > right) right = x;
      if (y < top) top = y;
      if (y > bottom) bottom = y;
    }
  }
  // What only one of the two pictures covers differs too.
  count += a.width * a.height + b.width * b.height - 2 * width * height;
  const sized = a.width !== b.width || a.height !== b.height;
  return { pixels: count, box: right === -1 ? "" : `x ${left}..${right}, y ${top}..${bottom}`, ...(sized ? { sizes: `${a.width}x${a.height} against ${b.width}x${b.height}` } : {}) };
}

/** Images of one width, one under the other. */
export function stack(images: Image[]): Image {
  const first = images[0]!;
  const height = images.reduce((sum, one) => sum + one.height, 0);
  const pixels = new Uint8Array(first.width * first.channels * height);
  let offset = 0;
  for (const one of images) {
    if (one.width !== first.width || one.channels !== first.channels) throw new Error("images of different widths cannot be stacked");
    const rows = one.pixels.subarray(0, one.width * one.channels * one.height);
    pixels.set(rows, offset);
    offset += rows.length;
  }
  return { width: first.width, height, channels: first.channels, pixels };
}

/** A PNG with no filtering: the same pixels always give the same bytes. */
export function encode(image: Image): Uint8Array {
  const stride = image.width * image.channels;
  const raw = new Uint8Array((stride + 1) * image.height);
  for (let row = 0; row < image.height; row++) raw.set(image.pixels.subarray(row * stride, (row + 1) * stride), row * (stride + 1) + 1);
  const chunk = (kind: string, body: Uint8Array) => {
    const out = new Uint8Array(12 + body.length);
    const view = new DataView(out.buffer);
    view.setUint32(0, body.length);
    out.set(new TextEncoder().encode(kind), 4);
    out.set(body, 8);
    view.setUint32(8 + body.length, Bun.hash.crc32(out.subarray(4, 8 + body.length)));
    return out;
  };
  const header = new Uint8Array(13);
  const view = new DataView(header.buffer);
  view.setUint32(0, image.width);
  view.setUint32(4, image.height);
  header.set([8, image.channels === 3 ? 2 : 6, 0, 0, 0], 8);
  return Buffer.concat([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", header), chunk("IDAT", deflateSync(raw, { level: 6 })), chunk("IEND", new Uint8Array(0))]);
}
