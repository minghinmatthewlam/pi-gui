import { spawn } from "node:child_process";
import { join } from "node:path";
import type { VisionImage } from "./vision-helper.js";

// Fixed program; image bytes travel on stdin, never through shell interpolation or disk.
const SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$null = [Windows.Media.Ocr.OcrEngine,Windows.Foundation,ContentType=WindowsRuntime]
$null = [Windows.Graphics.Imaging.BitmapDecoder,Windows.Foundation,ContentType=WindowsRuntime]
$null = [Windows.Graphics.Imaging.SoftwareBitmap,Windows.Foundation,ContentType=WindowsRuntime]
$taskMethod = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.IsGenericMethod -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq ('IAsyncOperation' + [char]96 + '1') } | Select-Object -First 1
function Await($operation, $resultType) {
  $task = $taskMethod.MakeGenericMethod($resultType).Invoke($null, @($operation))
  $task.GetAwaiter().GetResult()
}
$memory = $null; $stream = $null; $bitmap = $null
try {
  $bytes = [Convert]::FromBase64String([Console]::In.ReadToEnd())
  $memory = [IO.MemoryStream]::new($bytes)
  $stream = [System.IO.WindowsRuntimeStreamExtensions]::AsRandomAccessStream($memory)
  $decoder = Await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
  $originalWidth = [int]$decoder.PixelWidth
  $originalHeight = [int]$decoder.PixelHeight
  $max = [Math]::Min(2560, [Windows.Media.Ocr.OcrEngine]::MaxImageDimension)
  $scale = [Math]::Min(1, [Math]::Min($max / [double][Math]::Max($originalWidth, $originalHeight), [Math]::Sqrt(4000000 / ([double]$originalWidth * $originalHeight))))
  $transform = [Windows.Graphics.Imaging.BitmapTransform]::new()
  $transform.ScaledWidth = [uint32][Math]::Max(1, [Math]::Floor($originalWidth * $scale))
  $transform.ScaledHeight = [uint32][Math]::Max(1, [Math]::Floor($originalHeight * $scale))
  $bitmap = Await ($decoder.GetSoftwareBitmapAsync([Windows.Graphics.Imaging.BitmapPixelFormat]::Bgra8, [Windows.Graphics.Imaging.BitmapAlphaMode]::Ignore, $transform, [Windows.Graphics.Imaging.ExifOrientationMode]::RespectExifOrientation, [Windows.Graphics.Imaging.ColorManagementMode]::DoNotColorManage)) ([Windows.Graphics.Imaging.SoftwareBitmap])
  $languages = @([Windows.Media.Ocr.OcrEngine]::AvailableRecognizerLanguages)
  $selected = @($languages | Where-Object { $_.LanguageTag -match '^ru' } | Select-Object -First 1) + @($languages | Where-Object { $_.LanguageTag -match '^en' } | Select-Object -First 1)
  if ($selected.Count -eq 0) { $selected = @($languages | Select-Object -First 1) }
  $sections = @()
  foreach ($language in $selected) {
    $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($language)
    if ($null -eq $engine) { continue }
    $result = Await ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
    $lines = @()
    foreach ($line in @($result.Lines | Select-Object -First 80)) {
      $lineText = [string]$line.Text
      if (-not $lineText.Trim()) { continue }
      $minX = [double]::PositiveInfinity; $minY = [double]::PositiveInfinity; $maxX = [double]::NegativeInfinity; $maxY = [double]::NegativeInfinity
      foreach ($word in $line.Words) {
        $rect = $word.BoundingRect
        $x = [double]$rect.X; $y = [double]$rect.Y
        if ($x -lt $minX) { $minX = $x }
        if ($y -lt $minY) { $minY = $y }
        if (($x + [double]$rect.Width) -gt $maxX) { $maxX = $x + [double]$rect.Width }
        if (($y + [double]$rect.Height) -gt $maxY) { $maxY = $y + [double]$rect.Height }
      }
      if ([double]::IsInfinity($minX) -or $scale -le 0) { continue }
      $lines += [ordered]@{
        text = $lineText
        x = [Math]::Round($minX / $scale, 1)
        y = [Math]::Round($minY / $scale, 1)
        width = [Math]::Round(($maxX - $minX) / $scale, 1)
        height = [Math]::Round(($maxY - $minY) / $scale, 1)
      }
    }
    if ($lines.Count -gt 0) {
      $sections += [ordered]@{ language = $language.LanguageTag; lines = $lines }
    }
  }
  $payload = [ordered]@{ width = $originalWidth; height = $originalHeight; languages = @($sections) }
  [Console]::Write(($payload | ConvertTo-Json -Depth 6 -Compress))
} finally {
  if ($bitmap) { $bitmap.Dispose() }
  if ($stream) { $stream.Dispose() }
  if ($memory) { $memory.Dispose() }
}
`;

export type VisionOcrLine = {
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
};
export type VisionOcrSection = { language: string; lines: VisionOcrLine[] };
export type VisionOcrResult = {
  width: number;
  height: number;
  sections: VisionOcrSection[];
};

const EMPTY_OCR: VisionOcrResult = { width: 0, height: 0, sections: [] };
const MAX_OCR_STDOUT = 64_000;

function runOcrScript(data: string, signal?: AbortSignal): Promise<string> {
  const requestSignal = AbortSignal.any([AbortSignal.timeout(15_000), ...(signal ? [signal] : [])]);
  return new Promise((resolve, reject) => {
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
      if (output.length > MAX_OCR_STDOUT) child.kill();
    });
    child.stdin.on("error", () => undefined);
    child.on("error", () => {
      if (signal?.aborted) reject(signal.reason);
      else resolve("");
    });
    child.on("close", (code) => {
      if (signal?.aborted) reject(signal.reason);
      else resolve(code === 0 && output.length <= MAX_OCR_STDOUT ? output.trim() : "");
    });
    child.stdin.end(data);
  });
}

export function formatWindowsOcrText(result: VisionOcrResult): string {
  const sections: string[] = [];
  for (const section of result.sections) {
    let text = section.lines
      .map((line) => line.text)
      .join("\n")
      .trim();
    if (text.length > 1800) text = `${text.slice(0, 1800)} [truncated]`;
    if (text) sections.push(`${section.language}: ${text}`);
  }
  return sections.join("\n").trim().slice(0, 3600);
}

/** Optional OS OCR with line boxes; bounded and short-lived. Missing language packs never block the VLM. */
export async function readWindowsOcrLines(
  image: VisionImage,
  signal?: AbortSignal,
): Promise<VisionOcrResult> {
  signal?.throwIfAborted();
  if (process.platform !== "win32") return EMPTY_OCR;
  if (
    !image.data ||
    image.data.length > 14_000_000 ||
    !["image/png", "image/jpeg", "image/webp"].includes(image.mimeType)
  )
    return EMPTY_OCR;
  const output = await runOcrScript(image.data, signal);
  if (!output) return EMPTY_OCR;
  try {
    const parsed = JSON.parse(output) as {
      width?: unknown;
      height?: unknown;
      languages?: unknown;
    };
    const width = typeof parsed.width === "number" && parsed.width > 0 ? parsed.width : 0;
    const height = typeof parsed.height === "number" && parsed.height > 0 ? parsed.height : 0;
    const sections: VisionOcrSection[] = [];
    if (Array.isArray(parsed.languages)) {
      for (const rawSection of parsed.languages.slice(0, 4)) {
        if (!rawSection || typeof rawSection !== "object") continue;
        const language = (rawSection as { language?: unknown }).language;
        const rawLines = (rawSection as { lines?: unknown }).lines;
        if (typeof language !== "string" || !Array.isArray(rawLines)) continue;
        const lines: VisionOcrLine[] = [];
        for (const rawLine of rawLines.slice(0, 80)) {
          if (!rawLine || typeof rawLine !== "object") continue;
          const line = rawLine as Record<string, unknown>;
          const text = line.text;
          const x = line.x;
          const y = line.y;
          const lineWidth = line.width;
          const lineHeight = line.height;
          if (
            typeof text !== "string" ||
            !text.trim() ||
            typeof x !== "number" ||
            !Number.isFinite(x) ||
            typeof y !== "number" ||
            !Number.isFinite(y) ||
            typeof lineWidth !== "number" ||
            !Number.isFinite(lineWidth) ||
            lineWidth <= 0 ||
            typeof lineHeight !== "number" ||
            !Number.isFinite(lineHeight) ||
            lineHeight <= 0
          )
            continue;
          lines.push({
            text: text.slice(0, 300),
            x: Math.max(0, Math.min(width || x, x)),
            y: Math.max(0, Math.min(height || y, y)),
            width: Math.max(1, lineWidth),
            height: Math.max(1, lineHeight),
          });
        }
        if (lines.length) sections.push({ language, lines });
      }
    }
    return { width, height, sections };
  } catch {
    return EMPTY_OCR;
  }
}

/** Optional OS OCR, flattened to the historical text-only format. */
export async function readWindowsImageText(
  image: VisionImage,
  signal?: AbortSignal,
): Promise<string> {
  return formatWindowsOcrText(await readWindowsOcrLines(image, signal));
}
