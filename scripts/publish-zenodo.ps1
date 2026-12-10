<#
.SYNOPSIS
    Publish a LaTeX paper to Zenodo using the pre-reserved DOI workflow.

.DESCRIPTION
    1. Creates a draft deposition with prereserve_doi=true to obtain a reserved DOI.
    2. Stamps the reserved DOI into meta.json (if present) and main.tex (\date{...}).
    3. Recompiles main.pdf with pdflatex (+ bibtex/biber if .bib exists).
    4. Uploads main.pdf to the Zenodo bucket and publishes (unless -SkipPublish).
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [string]$PaperDir,

    [string]$Title,

    [string]$Description,

    [string]$Author = "Muja Kayadan",

    [string[]]$Keywords,

    [string]$TexFile = "main.tex",

    [switch]$Sandbox,

    [switch]$DryRun,

    [switch]$SkipPublish
)

$ErrorActionPreference = "Stop"

$resolvedDir = (Resolve-Path -Path $PaperDir).Path
$texPath = Join-Path $resolvedDir $TexFile
if (-not (Test-Path $texPath) -and $TexFile -eq "main.tex" -and (Test-Path (Join-Path $resolvedDir "paper.tex"))) {
    $TexFile = "paper.tex"
    $texPath = Join-Path $resolvedDir $TexFile
}
$jobName = [System.IO.Path]::GetFileNameWithoutExtension($TexFile)
$pdfFileName = "$jobName.pdf"
$pdfPath = Join-Path $resolvedDir $pdfFileName
$metaPath = Join-Path $resolvedDir "meta.json"

if (-not (Test-Path $texPath)) {
    throw "$TexFile not found in $resolvedDir"
}

$texContent = Get-Content -Path $texPath -Raw -Encoding UTF8
$metaObj = $null
if (Test-Path $metaPath) {
    $metaObj = Get-Content -Path $metaPath -Raw -Encoding UTF8 | ConvertFrom-Json
}

function Clean-LatexText {
    param(
        [string]$Text,
        [switch]$Html
    )
    if ([string]::IsNullOrWhiteSpace($Text)) { return "" }
    $s = $Text -replace '\\\$', "`0DOLLAR`0"
    $s = $s -replace '\\(?:cite|citep|citet|ref|eqref)\{[^{}]*\}', ''
    $s = $s -replace '\\(?:noindent|centering|medskip|bigskip|smallskip)\b', ''
    # Accents and special math constructs
    $s = $s -replace '\\v\{r\}', ([char]0x0159)
    $s = $s -replace '\\v\{R\}', ([char]0x0158)
    $s = $s -replace "\\'e|\\'\{e\}", ([char]0x00e9)
    $s = $s -replace '\\`e', ([char]0x00e8)
    $s = $s -replace '\\c\{c\}', ([char]0x00e7)
    $s = $s -replace '\\dot\{([^{}]+)\}', "`$1$([char]0x0307)"
    $s = $s -replace '\\mathbb\{Z\}', ([char]0x2124)
    $s = $s -replace '\\mathbb\{R\}', ([char]0x211d)
    $s = $s -replace '\\mathbb\{C\}', ([char]0x2102)
    $s = $s -replace '\\mathbb\{N\}', ([char]0x2115)
    $s = $s -replace '\\sqrt\{([^{}]*)\}', "$([char]0x221a)(`$1)"
    # Unwrap common inline LaTeX formatting and math-font macros (iterate for nested braces)
    $unwrapPattern = '\\(?:textbf|texttt|text|textrm|textsc|mbox|mathcal|mathrm|mathbf|mathit|operatorname)\{([^{}]*)\}'
    $italicPattern = '\\(?:emph|textit)\{([^{}]*)\}'
    for ($i = 0; $i -lt 8; $i++) {
        $next = [regex]::Replace($s, $unwrapPattern, '$1')
        $next = [regex]::Replace($next, $italicPattern, $(if ($Html) { '<em>$1</em>' } else { '$1' }))
        if ($next -eq $s) { break }
        $s = $next
    }
    $symbolMap = @(
        @('\\iff(?![A-Za-z])', [char]0x21d4), @('\\implies(?![A-Za-z])', [char]0x21d2),
        @('\\rightarrow(?![A-Za-z])|\\to(?![A-Za-z])', [char]0x2192), @('\\leftarrow(?![A-Za-z])', [char]0x2190),
        @('\\times(?![A-Za-z])', [char]0x00d7), @('\\cdot(?![A-Za-z])', [char]0x00b7), @('\\pm(?![A-Za-z])', [char]0x00b1),
        @('\\leq?(?![A-Za-z])', [char]0x2264), @('\\geq?(?![A-Za-z])', [char]0x2265),
        @('\\neq?(?![A-Za-z])', [char]0x2260), @('\\approx(?![A-Za-z])', [char]0x2248),
        @('\\sim(?![A-Za-z])', [char]0x223c), @('\\succ(?![A-Za-z])', [char]0x227b), @('\\prec(?![A-Za-z])', [char]0x227a),
        @('\\infty(?![A-Za-z])', [char]0x221e), @('\\partial(?![A-Za-z])', [char]0x2202), @('\\nabla(?![A-Za-z])', [char]0x2207),
        @('\\top(?![A-Za-z])', [char]0x22a4),
        @('\\alpha(?![A-Za-z])', [char]0x03b1), @('\\beta(?![A-Za-z])', [char]0x03b2), @('\\gamma(?![A-Za-z])', [char]0x03b3),
        @('\\delta(?![A-Za-z])', [char]0x03b4), @('\\Delta(?![A-Za-z])', [char]0x0394), @('\\varepsilon(?![A-Za-z])|\\epsilon(?![A-Za-z])', [char]0x03b5),
        @('\\theta(?![A-Za-z])', [char]0x03b8), @('\\Theta(?![A-Za-z])', [char]0x0398), @('\\kappa(?![A-Za-z])', [char]0x03ba),
        @('\\lambda(?![A-Za-z])', [char]0x03bb), @('\\Lambda(?![A-Za-z])', [char]0x039b), @('\\mu(?![A-Za-z])', [char]0x03bc),
        @('\\nu(?![A-Za-z])', [char]0x03bd), @('\\pi(?![A-Za-z])', [char]0x03c0), @('\\rho(?![A-Za-z])', [char]0x03c1),
        @('\\sigma(?![A-Za-z])', [char]0x03c3), @('\\Sigma(?![A-Za-z])', [char]0x03a3), @('\\tau(?![A-Za-z])', [char]0x03c4),
        @('\\varphi(?![A-Za-z])|\\phi(?![A-Za-z])', [char]0x03c6), @('\\Phi(?![A-Za-z])', [char]0x03a6),
        @('\\omega(?![A-Za-z])', [char]0x03c9), @('\\Omega(?![A-Za-z])', [char]0x03a9)
    )
    foreach ($pair in $symbolMap) {
        $s = $s -replace $pair[0], ([string]$pair[1])
    }
    $s = $s -replace '\\(cos|sin|tan|ln|log|exp)(?![A-Za-z])', '$1'
    if ($Html) {
        $s = $s -replace '_\{([^{}]+)\}', '<sub>$1</sub>'
        $s = $s -replace '\^\{([^{}]+)\}', '<sup>$1</sup>'
        $s = $s -replace '_([A-Za-z0-9*\u0370-\u03ff]+)', '<sub>$1</sub>'
        $s = $s -replace '\^([A-Za-z0-9+\-\u0370-\u03ff\u22a4]+)', '<sup>$1</sup>'
    }
    $s = $s -replace '\$', ''
    $s = $s -replace "`0DOLLAR`0", '$'
    $s = $s -replace '\\\\', ' '
    $s = $s -replace '---', ([char]0x2014)
    $s = $s -replace '--', ([char]0x2013)
    $s = $s -replace '~', ' '
    $s = $s -replace '\\[,;: ]', ' '
    $s = $s -replace '\\%', '%'
    $s = $s -replace '\\&', '&'
    $s = $s -replace '\\_', '_'
    $s = $s -replace '``|''''', '"'
    $s = ($s -replace '\s+', ' ').Trim()
    return $s
}

if ([string]::IsNullOrWhiteSpace($Title)) {
    if ($metaObj -and $metaObj.title) {
        $Title = [string]$metaObj.title
    } elseif ($texContent -match '\\title\{([^{}]+(?:\{[^{}]*\}[^{}]*)*)\}') {
        $Title = $Matches[1]
    } else {
        throw "Could not determine -Title from parameter, meta.json, or main.tex"
    }
}
$Title = Clean-LatexText $Title

if ([string]::IsNullOrWhiteSpace($Description)) {
    if ($metaObj -and $metaObj.description) {
        $Description = [string]$metaObj.description
    } elseif ($texContent -match '(?s)\\begin\{abstract\}(.*?)\\end\{abstract\}') {
        $Description = $Matches[1]
    } else {
        $Description = $Title
    }
}
$Description = Clean-LatexText $Description -Html

if ((-not $Keywords -or $Keywords.Count -eq 0) -and $metaObj -and $metaObj.tags) {
    $Keywords = @($metaObj.tags | ForEach-Object { [string]$_ })
}

$baseUrl = if ($Sandbox) { "https://sandbox.zenodo.org" } else { "https://zenodo.org" }

$token = $env:ZENODO_TOKEN
if ([string]::IsNullOrWhiteSpace($token)) {
    $token = [Environment]::GetEnvironmentVariable("ZENODO_TOKEN", "User")
}
if ([string]::IsNullOrWhiteSpace($token) -and -not $DryRun) {
    throw "ZENODO_TOKEN is not set in environment or User variables."
}

Write-Host "PaperDir    : $resolvedDir"
Write-Host "Target      : $baseUrl"
Write-Host "Title       : $Title"
Write-Host "Author      : $Author"
if ($Keywords -and $Keywords.Count -gt 0) {
    Write-Host "Keywords    : $($Keywords -join ', ')"
}

if ($DryRun) {
    $sampleDoi = if ($Sandbox) { "10.5072/zenodo.000000" } else { "10.5281/zenodo.000000" }
    Write-Host "[DryRun] 1. POST $baseUrl/api/deposit/depositions (prereserve_doi=true)"
    Write-Host "[DryRun] 2. Stamp reserved DOI ($sampleDoi) into meta.json (if present) and $TexFile"
    Write-Host "[DryRun] 3. Recompile $pdfFileName via pdflatex (+ bibtex/biber if .bib exists) in $resolvedDir"
    Write-Host "[DryRun] 4. PUT <bucketUrl>/$pdfFileName"
    if ($SkipPublish) {
        Write-Host "[DryRun] 5. SkipPublish set; leaving deposition as draft"
    } else {
        Write-Host "[DryRun] 5. POST $baseUrl/api/deposit/depositions/<id>/actions/publish"
    }
    return
}

if (-not $DryRun) {
    $isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
    if ($isAdmin) {
        throw "Do not run as Administrator: MiKTeX pdflatex refuses elevated privileges. Open a standard PowerShell window."
    }
}

$headers = @{
    Authorization  = "Bearer $token"
    "Content-Type" = "application/json"
}

$expectedDoiPrefix = if ($Sandbox) { "10.5072" } else { "10.5281" }
$doiPattern = [regex]::Escape($expectedDoiPrefix) + '/zenodo\.(\d+)'
$existingDoi = $null
$existingDepId = $null
if ($metaObj -and $metaObj.doi -and ([string]$metaObj.doi -match $doiPattern)) {
    $existingDoi = $Matches[0]
    $existingDepId = $Matches[1]
} elseif ($texContent -match $doiPattern) {
    $existingDoi = $Matches[0]
    $existingDepId = $Matches[1]
}

$depId = $null
$bucketUrl = $null
$reservedDoi = $null

if ($existingDepId) {
    Write-Host "1. Found existing Zenodo DOI ($existingDoi); checking deposition $existingDepId..."
    $existing = Invoke-RestMethod -Method Get -Uri "$baseUrl/api/deposit/depositions/$existingDepId" -Headers @{ Authorization = "Bearer $token" }
    if ($existing.submitted -eq $true) {
        $liveDoi = if ($existing.doi) { $existing.doi } else { $existingDoi }
        Write-Host "Already published: https://doi.org/$liveDoi — skipping."
        return
    }
    $depId = $existing.id
    $bucketUrl = $existing.links.bucket
    $reservedDoi = if ($existing.metadata.prereserve_doi.doi) { $existing.metadata.prereserve_doi.doi } else { $existingDoi }
    Write-Host "   Reusing draft deposition $depId (reserved DOI: $reservedDoi)"
} else {
    $metadata = @{
        title            = $Title
        upload_type      = "publication"
        publication_type = "article"
        description      = $Description
        creators         = @(@{ name = $Author })
        prereserve_doi   = $true
    }
    if ($Keywords -and $Keywords.Count -gt 0) {
        $metadata.keywords = $Keywords
    }

    $createBody = @{ metadata = $metadata } | ConvertTo-Json -Depth 6
    Write-Host "1. Creating draft deposition with prereserve_doi=true..."
    $deposition = Invoke-RestMethod -Method Post -Uri "$baseUrl/api/deposit/depositions" -Headers $headers -Body $createBody

    $depId = $deposition.id
    $bucketUrl = $deposition.links.bucket
    $reservedDoi = $deposition.metadata.prereserve_doi.doi
}

if ([string]::IsNullOrWhiteSpace($reservedDoi) -or [string]::IsNullOrWhiteSpace($bucketUrl)) {
    throw "Zenodo response missing prereserve_doi.doi or links.bucket"
}
Write-Host "   Deposition ID : $depId"
Write-Host "   Reserved DOI  : $reservedDoi"

# 2. Stamp DOI into meta.json (if present)
if (Test-Path $metaPath) {
    $metaJson = Get-Content -Path $metaPath -Raw -Encoding UTF8 | ConvertFrom-Json
    $metaJson | Add-Member -NotePropertyName "doi" -NotePropertyValue $reservedDoi -Force
    [System.IO.File]::WriteAllText($metaPath, (($metaJson | ConvertTo-Json -Depth 6) + "`n"), (New-Object System.Text.UTF8Encoding $false))
    Write-Host "2a. Stamped doi into $metaPath"
}

# Stamp DOI into main.tex inside \date{...} (stripped by blog AST importer, rendered by pdflatex)
$doiTexSnippet = "DOI: \texttt{$reservedDoi}"
if ($texContent -match [regex]::Escape($reservedDoi)) {
    $updatedTex = $texContent
    Write-Host "2b. DOI already present in $texPath"
} else {
    if ($texContent -match '\\href\{https://doi\.org/[^\s\}]+\}\{10\.[0-9]+/zenodo\.[0-9]+\}') {
        $updatedTex = [regex]::Replace($texContent, '\\href\{https://doi\.org/[^\s\}]+\}\{10\.[0-9]+/zenodo\.[0-9]+\}', "\texttt{$reservedDoi}")
    } elseif ($texContent -match '\\texttt\{10\.[0-9]+/zenodo\.[0-9]+\}') {
        $updatedTex = [regex]::Replace($texContent, '\\texttt\{10\.[0-9]+/zenodo\.[0-9]+\}', "\texttt{$reservedDoi}")
    } elseif ($texContent -match '\\date\{([^{}]*(?:\{[^{}]*\}[^{}]*)*)\}') {
        $existingDate = $Matches[1].Trim()
        $newDate = if ([string]::IsNullOrWhiteSpace($existingDate)) {
            "\date{$doiTexSnippet}"
        } else {
            "\date{$existingDate \quad $doiTexSnippet}"
        }
        $updatedTex = [regex]::Replace($texContent, '\\date\{[^{}]*(?:\{[^{}]*\}[^{}]*)*\}', [System.Text.RegularExpressions.MatchEvaluator]{ param($m) $newDate }, 1)
    } else {
        $updatedTex = $texContent -replace '(\\begin\{document\})', "\date{\today \quad $doiTexSnippet}`n`$1"
    }
    [System.IO.File]::WriteAllText($texPath, $updatedTex, (New-Object System.Text.UTF8Encoding $false))
    Write-Host "2b. Stamped DOI into $texPath"
}

# 3. Recompile PDF
Write-Host "3. Recompiling $pdfFileName..."
Push-Location $resolvedDir
try {
    $p1Out = & pdflatex -interaction=nonstopmode -halt-on-error $TexFile 2>&1
    if ($LASTEXITCODE -ne 0) {
        $p1Out | Select-Object -Last 20 | ForEach-Object { Write-Host $_ }
        throw "pdflatex pass 1 failed"
    }

    $hasBib = (Get-ChildItem -Path $resolvedDir -Filter "*.bib" -File | Measure-Object).Count -gt 0
    if ($hasBib) {
        if ($updatedTex -match '\\addbibresource') {
            $bibOut = & biber $jobName 2>&1
        } else {
            $bibOut = & bibtex $jobName 2>&1
        }
        if ($LASTEXITCODE -ne 0) {
            $bibOut | Select-Object -Last 20 | ForEach-Object { Write-Host $_ }
            throw "bibtex/biber failed"
        }
    }

    $p2Out = & pdflatex -interaction=nonstopmode -halt-on-error $TexFile 2>&1
    if ($LASTEXITCODE -ne 0) {
        $p2Out | Select-Object -Last 20 | ForEach-Object { Write-Host $_ }
        throw "pdflatex pass 2 failed"
    }
    $p3Out = & pdflatex -interaction=nonstopmode -halt-on-error $TexFile 2>&1
    if ($LASTEXITCODE -ne 0) {
        $p3Out | Select-Object -Last 20 | ForEach-Object { Write-Host $_ }
        throw "pdflatex pass 3 failed"
    }
} finally {
    Pop-Location
}

if (-not (Test-Path $pdfPath)) {
    throw "Compiled $pdfFileName not found at $pdfPath"
}

# 4. Upload PDF to bucket
Write-Host "4. Uploading $pdfFileName to Zenodo bucket..."
$uploadHeaders = @{
    Authorization  = "Bearer $token"
    "Content-Type" = "application/octet-stream"
}
Invoke-RestMethod -Method Put -Uri "$bucketUrl/$pdfFileName" -Headers $uploadHeaders -InFile $pdfPath | Out-Null

# 5. Publish unless -SkipPublish
if ($SkipPublish) {
    Write-Host "5. -SkipPublish set. Draft left at: $baseUrl/deposit/$depId (reserved DOI: $reservedDoi)"
} else {
    Write-Host "5. Publishing deposition $depId..."
    $pubHeaders = @{ Authorization = "Bearer $token" }
    $published = Invoke-RestMethod -Method Post -Uri "$baseUrl/api/deposit/depositions/$depId/actions/publish" -Headers $pubHeaders
    Write-Host "Published! Live DOI: https://doi.org/$($published.doi)"
}
