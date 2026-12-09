<#
.SYNOPSIS
    Batch-publish all 8 unpublished papers across the workspace to Zenodo.

.DESCRIPTION
    Iterates over the 3 standalone papers in D:\Codes\papers\papers\* and the
    5 unpublished code-backed papers (skipping egg-sexing\papers\paper1, which
    already has Scientific Reports DOI 10.1038/s41598-023-27772-4), invoking
    publish-zenodo.mjs with a 2000ms inter-paper delay.
#>
[CmdletBinding()]
param(
    [switch]$Sandbox,
    [switch]$DryRun,
    [switch]$SkipPublish
)

$ErrorActionPreference = "Stop"

$mjsScript = Join-Path $PSScriptRoot "publish-zenodo.mjs"

$targets = @(
    "D:\Codes\papers\papers\antarctica-mu-hypothesis",
    "D:\Codes\papers\papers\foliation-light-5d-sfed",
    "D:\Codes\papers\papers\foliation-unification-11d",
    "D:\Codes\monarchy-vs-democracy\paper",
    "D:\Codes\genoformer\paper",
    "D:\Codes\fairfield-wildlife\paper",
    "D:\Codes\rf-energy-harvesting\paper",
    "D:\Codes\egg-sexing\papers\paper2"
)

for ($i = 0; $i -lt $targets.Count; $i++) {
    $dir = $targets[$i]
    if (-not (Test-Path $dir)) {
        Write-Warning "Skipping missing directory: $dir"
        continue
    }

    $argsList = @($mjsScript, "--paper-dir", $dir)
    if ($Sandbox) { $argsList += "--sandbox" }
    if ($DryRun) { $argsList += "--dry-run" }
    if ($SkipPublish) { $argsList += "--skip-publish" }

    Write-Host "=== Publishing $dir ==="
    & node @argsList
    if ($LASTEXITCODE -ne 0) {
        throw "publish-zenodo.mjs failed for $dir"
    }

    if ($i -lt ($targets.Count - 1) -and -not $DryRun) {
        Start-Sleep -Milliseconds 2000
    }
}
