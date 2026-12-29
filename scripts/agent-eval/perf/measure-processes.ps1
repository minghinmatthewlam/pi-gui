param([Parameter(Mandatory=$true)][string]$OutputDirectory, [Parameter(ValueFromRemainingArguments=$true)][string[]]$BenchmarkArguments)
$ErrorActionPreference = 'Stop'
$outputRoot = [IO.Path]::GetFullPath($OutputDirectory)
$allowedRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../../../.artifacts/tool-performance-2026-12-12'))
if (-not $outputRoot.StartsWith($allowedRoot + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)) { throw 'Output must stay within the performance artifacts directory' }
[IO.Directory]::CreateDirectory($outputRoot) | Out-Null
$compiler = Join-Path $env:SystemRoot 'Microsoft.NET/Framework64/v4.0.30319/csc.exe'
$observer = Join-Path $outputRoot 'process-metrics.exe'
& $compiler /nologo /optimize+ /platform:x64 /r:System.Web.Extensions.dll "/out:$observer" (Join-Path $PSScriptRoot 'ProcessMetrics.cs')
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
& $observer (Get-Command node).Source $outputRoot (Join-Path $PSScriptRoot 'tool-benchmark.mjs') "--out=$outputRoot" @BenchmarkArguments
exit $LASTEXITCODE
