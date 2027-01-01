/** Reads the QR code in a picture. Loaded when a person starts the camera: few do, and it is large for a first download. */
import jsQR from 'jsqr';

/**
 * Each point as the mean of the four beside it, in grey. In poor light a camera's own speckle is otherwise taken for parts of
 * codes all over the picture, and nothing is read.
 */
function softened(from: Uint8ClampedArray, width: number, height: number): Uint8ClampedArray {
  const grey = new Uint8ClampedArray(width * height);
  for (let i = 0; i < grey.length; i += 1)
    grey[i] = 0.3 * (from[4 * i] ?? 0) + 0.59 * (from[4 * i + 1] ?? 0) + 0.11 * (from[4 * i + 2] ?? 0);
  const soft = new Uint8ClampedArray(from.length).fill(255);
  for (let y = 0; y < height; y += 1)
    for (let x = 0; x < width; x += 1) {
      const at = y * width + x;
      const beside = x + 1 < width ? 1 : 0;
      const under = y + 1 < height ? width : 0;
      const sum =
        (grey[at] ?? 0) + (grey[at + beside] ?? 0) + (grey[at + under] ?? 0) + (grey[at + beside + under] ?? 0);
      soft.fill(sum / 4, 4 * at, 4 * at + 3);
    }
  return soft;
}

/**
 * What the code in a picture holds, or null where none is read. This wallet draws every code dark on light.
 *
 * @param isSpeckled whether to soften the picture first: that reads in poor light, and loses a code that is seen small and sharp.
 */
export function codeInAPicture(
  picture: Uint8ClampedArray,
  width: number,
  height: number,
  isSpeckled: boolean
): Uint8Array | null {
  const seen = isSpeckled ? softened(picture, width, height) : picture;
  const found = jsQR(seen, width, height, { inversionAttempts: 'dontInvert' });
  return found === null || found.binaryData.length === 0 ? null : Uint8Array.from(found.binaryData);
}
