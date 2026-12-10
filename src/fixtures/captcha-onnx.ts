import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { inflateSync } from "node:zlib";
import { EnvError } from "./env-error.ts";

export interface CaptchaPreprocessedInput {
  data: Float32Array;
  dims: number[];
}

export interface CaptchaOptions {
  modelPath?: string;
  alphabet?: string;
  inputName?: string;
  outputName?: string;
  width?: number;
  height?: number;
  channels?: 1 | 3;
  blankIndex?: number;
  useSessionCache?: boolean;
  preprocess?: (imageBuffer: Buffer) => CaptchaPreprocessedInput;
  decodeOutput?: (outputData: ArrayLike<number>, dims: readonly number[], alphabet: string) => string;
}

interface OrtTensor {
  data: ArrayLike<number | bigint | string>;
  dims: readonly number[];
}

interface OrtInputMetadataEntry {
  dimensions?: readonly (number | string)[];
}

interface OrtInferenceSession {
  inputNames: readonly string[];
  outputNames: readonly string[];
  inputMetadata?: Readonly<Record<string, OrtInputMetadataEntry>>;
  run(feeds: Record<string, unknown>): Promise<Record<string, OrtTensor>>;
}

interface OrtModule {
  InferenceSession: {
    create(path: string): Promise<OrtInferenceSession>;
  };
  Tensor: new (type: string, data: Float32Array, dims: readonly number[]) => unknown;
}

const DEFAULT_ALPHABET = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ";
const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

const sessionCache = new Map<string, OrtInferenceSession>();

export function clearCaptchaSessionCache(): void {
  sessionCache.clear();
}

function paethPredictor(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

interface DecodedImage {
  width: number;
  height: number;
  channels: 1 | 3;
  pixels: Uint8Array;
}

function tryDecodePng(buffer: Buffer): DecodedImage | null {
  if (buffer.length < 33 || !buffer.subarray(0, 8).equals(PNG_SIGNATURE)) {
    return null;
  }

  let offset = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  const idatChunks: Buffer[] = [];

  while (offset + 8 <= buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.subarray(offset + 4, offset + 8).toString("ascii");
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > buffer.length) {
      break;
    }

    const chunkData = buffer.subarray(dataStart, dataEnd);
    if (type === "IHDR" && length >= 13) {
      width = chunkData.readUInt32BE(0);
      height = chunkData.readUInt32BE(4);
      bitDepth = chunkData[8] ?? 0;
      colorType = chunkData[9] ?? 0;
    } else if (type === "IDAT") {
      idatChunks.push(chunkData);
    } else if (type === "IEND") {
      break;
    }

    offset = dataEnd + 4;
  }

  if (width <= 0 || height <= 0 || bitDepth !== 8 || idatChunks.length === 0) {
    return null;
  }

  const samplesPerPixel =
    colorType === 0 ? 1 : colorType === 2 ? 3 : colorType === 4 ? 2 : colorType === 6 ? 4 : 0;
  if (samplesPerPixel === 0) {
    return null;
  }

  const inflated = inflateSync(Buffer.concat(idatChunks));
  const stride = width * samplesPerPixel;
  const raw = new Uint8Array(height * stride);

  let inPos = 0;
  for (let y = 0; y < height; y += 1) {
    const filterType = inflated[inPos++] ?? 0;
    const rowStart = y * stride;
    for (let x = 0; x < stride; x += 1) {
      const val = inflated[inPos++] ?? 0;
      const left = x >= samplesPerPixel ? (raw[rowStart + x - samplesPerPixel] ?? 0) : 0;
      const up = y > 0 ? (raw[rowStart - stride + x] ?? 0) : 0;
      const upLeft =
        y > 0 && x >= samplesPerPixel ? (raw[rowStart - stride + x - samplesPerPixel] ?? 0) : 0;

      let recon = val;
      if (filterType === 1) {
        recon = (val + left) & 0xff;
      } else if (filterType === 2) {
        recon = (val + up) & 0xff;
      } else if (filterType === 3) {
        recon = (val + Math.floor((left + up) / 2)) & 0xff;
      } else if (filterType === 4) {
        recon = (val + paethPredictor(left, up, upLeft)) & 0xff;
      }
      raw[rowStart + x] = recon;
    }
  }

  if (samplesPerPixel === 1 || samplesPerPixel === 3) {
    return { width, height, channels: samplesPerPixel, pixels: raw };
  }

  // Drop alpha channel for colorType 4 (GA) and 6 (RGBA)
  const outChannels: 1 | 3 = samplesPerPixel === 2 ? 1 : 3;
  const pixels = new Uint8Array(width * height * outChannels);
  for (let i = 0; i < width * height; i += 1) {
    const srcIdx = i * samplesPerPixel;
    const dstIdx = i * outChannels;
    if (outChannels === 1) {
      pixels[dstIdx] = raw[srcIdx] ?? 0;
    } else {
      pixels[dstIdx] = raw[srcIdx] ?? 0;
      pixels[dstIdx + 1] = raw[srcIdx + 1] ?? 0;
      pixels[dstIdx + 2] = raw[srcIdx + 2] ?? 0;
    }
  }

  return { width, height, channels: outChannels, pixels };
}

function resolveTargetShape(
  session: OrtInferenceSession,
  inputName: string,
  options?: CaptchaOptions,
): { channels: 1 | 3; height: number; width: number } {
  const defaultChannels = options?.channels ?? 1;
  const defaultHeight = options?.height ?? 40;
  const defaultWidth = options?.width ?? 128;

  const meta = session.inputMetadata?.[inputName];
  const dims = meta?.dimensions;
  if (dims && dims.length === 4) {
    const d1 = typeof dims[1] === "number" && dims[1] > 0 ? dims[1] : defaultChannels;
    const d2 = typeof dims[2] === "number" && dims[2] > 0 ? dims[2] : defaultHeight;
    const d3 = typeof dims[3] === "number" && dims[3] > 0 ? dims[3] : defaultWidth;
    const channels: 1 | 3 = d1 === 3 ? 3 : 1;
    return { channels, height: d2, width: d3 };
  }

  return { channels: defaultChannels, height: defaultHeight, width: defaultWidth };
}

function defaultPreprocess(
  buffer: Buffer,
  channels: 1 | 3,
  height: number,
  width: number,
): CaptchaPreprocessedInput {
  const data = new Float32Array(channels * height * width);
  const decoded = tryDecodePng(buffer);

  if (!decoded) {
    for (let i = 0; i < data.length; i += 1) {
      data[i] = (buffer[i % buffer.length] ?? 0) / 255;
    }
    return { data, dims: [1, channels, height, width] };
  }

  for (let y = 0; y < height; y += 1) {
    const srcY = Math.min(decoded.height - 1, Math.floor((y * decoded.height) / height));
    for (let x = 0; x < width; x += 1) {
      const srcX = Math.min(decoded.width - 1, Math.floor((x * decoded.width) / width));
      const srcIdx = (srcY * decoded.width + srcX) * decoded.channels;

      if (channels === 1) {
        let gray: number;
        if (decoded.channels === 1) {
          gray = decoded.pixels[srcIdx] ?? 0;
        } else {
          const r = decoded.pixels[srcIdx] ?? 0;
          const g = decoded.pixels[srcIdx + 1] ?? 0;
          const b = decoded.pixels[srcIdx + 2] ?? 0;
          gray = 0.299 * r + 0.587 * g + 0.114 * b;
        }
        data[y * width + x] = gray / 255;
      } else {
        for (let c = 0; c < 3; c += 1) {
          const val =
            decoded.channels === 1
              ? (decoded.pixels[srcIdx] ?? 0)
              : (decoded.pixels[srcIdx + c] ?? 0);
          data[c * height * width + y * width + x] = val / 255;
        }
      }
    }
  }

  return { data, dims: [1, channels, height, width] };
}

function greedyDecodeCtc(
  outputData: ArrayLike<number>,
  dims: readonly number[],
  alphabet: string,
  blankIndex?: number,
): string {
  if (dims.length === 0 || outputData.length === 0) {
    return "";
  }

  let timeSteps = 1;
  let numClasses = outputData.length;

  if (dims.length === 2) {
    timeSteps = dims[0] ?? 1;
    numClasses = dims[1] ?? outputData.length;
  } else if (dims.length >= 3) {
    // Handle [batch=1, seq, classes] or [seq, batch=1, classes]
    const d0 = dims[0] ?? 1;
    const d1 = dims[1] ?? 1;
    timeSteps = d0 === 1 ? d1 : d0;
    numClasses = dims[dims.length - 1] ?? alphabet.length + 1;
  }

  const effectiveBlank = blankIndex ?? (numClasses > alphabet.length ? 0 : -1);
  const chars: string[] = [];
  let prevIdx = -1;

  for (let t = 0; t < timeSteps; t += 1) {
    const offset = t * numClasses;
    let bestIdx = 0;
    let bestScore = -Infinity;
    for (let c = 0; c < numClasses; c += 1) {
      const score = outputData[offset + c] ?? -Infinity;
      if (score > bestScore) {
        bestScore = score;
        bestIdx = c;
      }
    }

    if (bestIdx !== effectiveBlank && bestIdx !== prevIdx) {
      const charIdx = effectiveBlank === 0 ? bestIdx - 1 : bestIdx;
      const ch = alphabet[charIdx];
      if (ch !== undefined) {
        chars.push(ch);
      }
    }
    prevIdx = bestIdx;
  }

  return chars.join("");
}

/**
 * Recognizes a captcha image buffer using an ONNX model via `onnxruntime-node`.
 * Any missing model, invalid input, or runtime inference failure throws `EnvError`.
 */
export async function recognizeCaptcha(
  imageBuffer: Buffer | Uint8Array,
  modelPath: string,
  options?: CaptchaOptions,
): Promise<string> {
  const buf = Buffer.isBuffer(imageBuffer) ? imageBuffer : Buffer.from(imageBuffer);
  if (buf.length === 0) {
    throw new EnvError("Captcha image buffer is empty.", "CAPTCHA_EMPTY_IMAGE");
  }

  const effectiveModelPath = options?.modelPath ?? modelPath;
  if (!effectiveModelPath || !existsSync(effectiveModelPath)) {
    throw new EnvError(
      `Captcha ONNX model file not found: "${effectiveModelPath}".`,
      "CAPTCHA_MODEL_MISSING",
    );
  }

  const resolvedModelPath = resolve(effectiveModelPath);

  let ort: OrtModule;
  try {
    ort = (await import("onnxruntime-node")) as unknown as OrtModule;
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    throw new EnvError(
      `Failed to load onnxruntime-node: ${reason}`,
      "CAPTCHA_RUNTIME_LOAD_FAILED",
      { cause: err },
    );
  }

  let session: OrtInferenceSession | undefined;
  const useCache = options?.useSessionCache ?? true;
  if (useCache) {
    session = sessionCache.get(resolvedModelPath);
  }

  if (!session) {
    try {
      session = await ort.InferenceSession.create(resolvedModelPath);
      if (useCache) {
        sessionCache.set(resolvedModelPath, session);
      }
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      throw new EnvError(
        `Failed to create ONNX inference session for "${resolvedModelPath}": ${reason}`,
        "CAPTCHA_SESSION_FAILED",
        { cause: err },
      );
    }
  }

  const inputName = options?.inputName ?? session.inputNames[0];
  const outputName = options?.outputName ?? session.outputNames[0];
  if (!inputName || !outputName) {
    throw new EnvError(
      `ONNX captcha model "${resolvedModelPath}" has missing input/output tensor names.`,
      "CAPTCHA_INVALID_MODEL",
    );
  }

  try {
    const preprocessed = options?.preprocess
      ? options.preprocess(buf)
      : (() => {
          const shape = resolveTargetShape(session, inputName, options);
          return defaultPreprocess(buf, shape.channels, shape.height, shape.width);
        })();

    const tensor = new ort.Tensor("float32", preprocessed.data, preprocessed.dims);
    const outputs = await session.run({ [inputName]: tensor });
    const outputTensor = outputs[outputName];
    if (!outputTensor) {
      throw new EnvError(
        `ONNX captcha inference did not produce output tensor "${outputName}".`,
        "CAPTCHA_INFERENCE_FAILED",
      );
    }

    const numericData = Array.from(outputTensor.data as ArrayLike<number>, (v) => Number(v));
    const alphabet = options?.alphabet ?? DEFAULT_ALPHABET;
    const decoded = options?.decodeOutput
      ? options.decodeOutput(numericData, outputTensor.dims, alphabet)
      : greedyDecodeCtc(numericData, outputTensor.dims, alphabet, options?.blankIndex);

    if (!decoded) {
      throw new EnvError(
        "ONNX captcha inference returned an empty prediction.",
        "CAPTCHA_EMPTY_PREDICTION",
      );
    }
    return decoded;
  } catch (err) {
    if (err instanceof EnvError) {
      throw err;
    }
    const reason = err instanceof Error ? err.message : String(err);
    throw new EnvError(`Captcha ONNX inference failed: ${reason}`, "CAPTCHA_INFERENCE_FAILED", {
      cause: err,
    });
  }
}
