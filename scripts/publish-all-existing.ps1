<#
.SYNOPSIS
    Batch-publish all 8 unpublished papers across the workspace to Zenodo.

.DESCRIPTION
    Iterates over the 3 standalone papers in D:\Codes\papers\papers\* and the
    5 unpublished code-backed papers (skipping egg-sexing\papers\paper1, which
    already has Scientific Reports DOI 10.1038/s41598-023-27772-4).
#>
[CmdletBinding()]
param(
    [switch]$Sandbox,
    [switch]$DryRun,
    [switch]$SkipPublish
)

$ErrorActionPreference = "Stop"

$publishScript = Join-Path $PSScriptRoot "publish-zenodo.ps1"

$targets = @(
    @{ Dir = "D:\Codes\papers\papers\antarctica-mu-hypothesis" },
    @{ Dir = "D:\Codes\papers\papers\foliation-light-5d-sfed" },
    @{ Dir = "D:\Codes\papers\papers\foliation-unification-11d" },
    @{ Dir = "D:\Codes\monarchy-vs-democracy\paper" },
    @{ Dir = "D:\Codes\genoformer\paper" },
    @{ Dir = "D:\Codes\fairfield-wildlife-v2\paper" },
    @{ Dir = "D:\Codes\rf-energy-harvesting\paper" },
    @{ Dir = "D:\Codes\egg-sexing\papers\paper2" }
)

foreach ($t in $targets) {
    if (-not (Test-Path $t.Dir)) {
        Write-Warning "Skipping missing directory: $($t.Dir)"
        continue
    }
    Write-Host "=== Publishing $($t.Dir) ==="
    $params = @{ PaperDir = $t.Dir }
    if ($Sandbox) { $params.Sandbox = $true }
    if ($DryRun) { $params.DryRun = $true }
    if ($SkipPublish) { $params.SkipPublish = $true }
    & $publishScript @params
}
