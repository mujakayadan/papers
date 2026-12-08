<#
.SYNOPSIS
    Update Zenodo metadata (clean Title & Description) across all published papers.

.DESCRIPTION
    Runs `node scripts/publish-zenodo.mjs --paper-dir <dir> --update-metadata-only`
    across all 8 workspace papers, skipping any without a Zenodo DOI, with a 1.5s
    delay between requests to avoid Zenodo WAF rate limiting.
#>
[CmdletBinding()]
param(
    [switch]$Sandbox,
    [switch]$DryRun
)

$ErrorActionPreference = "Stop"

$mjsScript = Join-Path $PSScriptRoot "publish-zenodo.mjs"
$expectedPrefix = if ($Sandbox) { "10.5072" } else { "10.5281" }
$doiPattern = [regex]::Escape($expectedPrefix) + '/zenodo\.\d+'

$targets = @(
    "D:\Codes\papers\papers\antarctica-mu-hypothesis",
    "D:\Codes\papers\papers\foliation-light-5d-sfed",
    "D:\Codes\papers\papers\foliation-unification-11d",
    "D:\Codes\monarchy-vs-democracy\paper",
    "D:\Codes\genoformer\paper",
    "D:\Codes\fairfield-wildlife-v2\paper",
    "D:\Codes\rf-energy-harvesting\paper",
    "D:\Codes\egg-sexing\papers\paper2"
)

for ($i = 0; $i -lt $targets.Count; $i++) {
    $dir = $targets[$i]
    if (-not (Test-Path $dir)) {
        Write-Warning "Skipping missing directory: $dir"
        continue
    }

    $hasDoi = $false
    $metaPath = Join-Path $dir "meta.json"
    if (Test-Path $metaPath) {
        $metaRaw = Get-Content -Path $metaPath -Raw -Encoding UTF8
        if ($metaRaw -match $doiPattern) { $hasDoi = $true }
    }
    if (-not $hasDoi) {
        foreach ($texName in @("main.tex", "paper.tex")) {
            $texPath = Join-Path $dir $texName
            if (Test-Path $texPath) {
                $texRaw = Get-Content -Path $texPath -Raw -Encoding UTF8
                if ($texRaw -match $doiPattern) { $hasDoi = $true; break }
            }
        }
    }

    if (-not $hasDoi) {
        Write-Host "Skipping $dir (no $expectedPrefix/zenodo.* DOI found)"
        continue
    }

    $argsList = @($mjsScript, "--paper-dir", $dir, "--update-metadata-only")
    if ($Sandbox) { $argsList += "--sandbox" }
    if ($DryRun) { $argsList += "--dry-run" }

    Write-Host "=== Updating metadata: $dir ==="
    & node @argsList
    if ($LASTEXITCODE -ne 0) {
        throw "publish-zenodo.mjs failed for $dir"
    }

    if ($i -lt ($targets.Count - 1) -and -not $DryRun) {
        Start-Sleep -Milliseconds 1500
    }
}
