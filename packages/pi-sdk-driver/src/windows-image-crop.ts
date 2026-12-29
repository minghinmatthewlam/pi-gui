import { spawn } from "node:child_process";
import { join } from "node:path";
import type { VisionImage } from "./vision-helper.js";

// Fixed program; the image data travels on stdin, never through shell interpolation or disk.
const SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName System.Drawing
$stream = $null; $source = $null; $bitmap = $null; $graphics = $null; $output = $null
try {
  $meta = ([Console]::In.ReadLine() -split ' ')
  $cropX = [int]$meta[0]; $cropY = [int]$meta[1]; $cropWidth = [int]$meta[2]; $cropHeight = [int]$meta[3]
  $scale = [double]::Parse($meta[4], [Globalization.CultureInfo]::InvariantCulture)
  $bytes = [Convert]::FromBase64String(([Console]::In.ReadToEnd()).Trim())
  $stream = [IO.MemoryStream]::new($bytes)
  $source = [System.Drawing.Image]::FromStream($stream)
  $cropWidth = [Math]::Max(1, [Math]::Min($cropWidth, $source.Width - $cropX))
  $cropHeight = [Math]::Max(1, [Math]::Min($cropHeight, $source.Height - $cropY))
  if ($cropX -lt 0 -or $cropY -lt 0 -or $cropX -ge $source.Width -or $cropY -ge $source.Height) { throw 'Crop rectangle is outside the image.' }
  $outWidth = [Math]::Max(1, [int][Math]::Round($cropWidth * $scale))
  $outHeight = [Math]::Max(1, [int][Math]::Round($cropHeight * $scale))
  if ($outWidth -gt 2560 -or $outHeight -gt 2560 -or ([long]$outWidth * $outHeight) -gt 4000000) { throw 'Crop output exceeds bounds.' }
  $bitmap = New-Object System.Drawing.Bitmap($outWidth, $outHeight)
  $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
  $graphics.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $dest = New-Object System.Drawing.Rectangle(0, 0, $outWidth, $outHeight)
  $sourceRect = New-Object System.Drawing.Rectangle($cropX, $cropY, $cropWidth, $cropHeight)
  $graphics.DrawImage($source, $dest, $sourceRect, [System.Drawing.GraphicsUnit]::Pixel)
  $output = New-Object IO.MemoryStream
  $bitmap.Save($output, [System.Drawing.Imaging.ImageFormat]::Png)
  [Console]::Write([Convert]::ToBase64String($output.ToArray()))
} finally {
  if ($output) { $output.Dispose() }
  if ($graphics) { $graphics.Dispose() }
  if ($bitmap) { $bitmap.Dispose() }
  if ($source) { $source.Dispose() }
  if ($stream) { $stream.Dispose() }
}
`;

export type ImageCropRect = { x: number; y: number; width: number; height: number };
const MAX_CROP_STDOUT = 16_000_000;

/** Crops and scales an image on Windows without exposing files or shell interpolation. */
export async function cropWindowsImage(
  image: VisionImage,
  rect: ImageCropRect,
  scale: number,
  signal?: AbortSignal,
): Promise<VisionImage> {
  signal?.throwIfAborted();
  if (process.platform !== "win32") throw new Error("Image cropping is only available on Windows.");
  if (
    !image.data ||
    image.data.length > 14_000_000 ||
    !["image/png", "image/jpeg", "image/webp"].includes(image.mimeType)
  )
    throw new Error("Vision helper requires a PNG, JPEG or WebP image up to 10 MB.");
  if (
    !Number.isFinite(rect.x) ||
    !Number.isFinite(rect.y) ||
    !Number.isFinite(rect.width) ||
    !Number.isFinite(rect.height) ||
    rect.x < 0 ||
    rect.y < 0 ||
    rect.width < 1 ||
    rect.height < 1 ||
    !Number.isFinite(scale) ||
    scale < 0.1 ||
    scale > 4
  )
    throw new Error("Invalid image crop.");
  const requestSignal = AbortSignal.any([AbortSignal.timeout(15_000), ...(signal ? [signal] : [])]);
  const meta = `${Math.round(rect.x)} ${Math.round(rect.y)} ${Math.round(rect.width)} ${Math.round(rect.height)} ${scale.toFixed(3)}\n`;
  const data = await new Promise<string>((resolve, reject) => {
    const child = spawn(
      join(
        process.env.SystemRoot ?? "C:/Windows",
        "System32/WindowsPowerShell/v1.0/powershell.exe",
      ),
      [
        "-NoProfile",
        "-NonInteractive",
        "-EncodedCommand",
        Buffer.from(SCRIPT, "utf16le").toString("base64"),
      ],
      { windowsHide: true, signal: requestSignal, stdio: ["pipe", "pipe", "ignore"] },
    );
    let output = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (text: string) => {
      output += text;
      if (output.length > MAX_CROP_STDOUT) child.kill();
    });
    child.stdin.on("error", () => undefined);
    child.on("error", (error) => {
      if (signal?.aborted) reject(signal.reason);
      else reject(error);
    });
    child.on("close", (code) => {
      if (signal?.aborted) reject(signal.reason);
      else if (code === 0 && output.length > 0 && output.length <= MAX_CROP_STDOUT)
        resolve(output.trim());
      else reject(new Error("Image crop failed."));
    });
    child.stdin.end(meta + image.data);
  });
  if (!data.startsWith("iVBOR")) throw new Error("Image crop did not return PNG data.");
  return { type: "image", mimeType: "image/png", data };
}
