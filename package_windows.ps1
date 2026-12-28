param(
    [string] $Python = 'python',
    [string] $OutputDir = '发布',
    [string] $ZipPath = "$OutputDir\Lumina.zip",
    [switch] $IncludeDanbooru,
    [switch] $SkipUiBuild
)
# Builds the friend-ready, single-file Windows app: frontend + samples + offline
# prompt lexicon inside one EXE. Personal data/ is never an input to the build.
$ErrorActionPreference = 'Stop'
$oldUtf8 = $env:PYTHONUTF8
Push-Location -LiteralPath $PSScriptRoot
try {
    $root = (Get-Location).Path
    $out = [System.IO.Path]::GetFullPath((Join-Path $root $OutputDir))
    $zip = [System.IO.Path]::GetFullPath((Join-Path $root $ZipPath))
    $work = Join-Path $root '.work\friend-build'
    New-Item -ItemType Directory -Force -Path $out, $work | Out-Null

    # Keep the snapshots, embedded notices and ZIP notices in sync.
    $sources = @('grimoire')
    if ($IncludeDanbooru) { $sources += 'danbooru' }
    $inputs = @('samples\index.json', '友享版说明.txt', 'MCP接入.md')
    foreach ($source in $sources) {
        $inputs += "lexicon\$source.jsonl.gz"
        $inputs += "lexicon\LICENSE.$source"
    }
    foreach ($required in $inputs) {
        if (-not (Test-Path -LiteralPath (Join-Path $root $required) -PathType Leaf)) { throw "Missing build input: $required" }
    }
    if (-not (Get-Command $Python -ErrorAction SilentlyContinue)) {
        $Python = (Resolve-Path -LiteralPath $Python -ErrorAction Stop).Path
    }

    if (-not $SkipUiBuild) {
        # Windows PowerShell 5.1 turns native stderr notices into error records,
        # so judge the build by its exit code instead of $ErrorActionPreference.
        $ErrorActionPreference = 'Continue'
        npm.cmd run build *> (Join-Path $work 'ui-build.log')
        $uiCode = $LASTEXITCODE
        $ErrorActionPreference = 'Stop'
        if ($uiCode) { Get-Content -LiteralPath (Join-Path $work 'ui-build.log') -Tail 30; throw 'UI build failed' }
    }

    if (-not (Test-Path -LiteralPath (Join-Path $root 'dist\index.html') -PathType Leaf)) {
        throw 'Missing dist/index.html. Run npm ci and npm run build before using -SkipUiBuild.'
    }

    # Never ship the user's live database, extra files or caches from lexicon/.
    $env:PYTHONUTF8 = '1'
    $bundle = Join-Path $work 'lexicon'
    $dictionaryArgs = @('-m', 'gallery.lexicon', '--bundle', $bundle)
    if ($IncludeDanbooru) { $dictionaryArgs += '--include-danbooru' }
    & $Python @dictionaryArgs
    if ($LASTEXITCODE) { throw 'Dictionary build failed' }
    $data = @(
        '--add-data', "$root\dist;dist",
        '--add-data', "$root\samples;samples",
        '--add-data', "$bundle\catalog.sqlite3;lexicon"
    )
    foreach ($source in $sources) {
        $data += @('--add-data', "$root\lexicon\LICENSE.$source;lexicon")
    }
    $hidden = @(
        '--hidden-import', 'pystray._win32',
        '--hidden-import', 'uvicorn.loops.asyncio',
        '--hidden-import', 'uvicorn.protocols.http.h11_impl',
        '--hidden-import', 'uvicorn.lifespan.on'
    )
    $ErrorActionPreference = 'Continue'
    & $Python -m PyInstaller --onefile --windowed --noconfirm --clean --name Lumina `
        --icon "$root\public\lumina.ico" --specpath $work --workpath (Join-Path $work 'work') `
        --distpath $out @data @hidden (Join-Path $root 'start.py') *> (Join-Path $work 'pyinstaller.log')
    $pyCode = $LASTEXITCODE
    $ErrorActionPreference = 'Stop'
    if ($pyCode -or -not (Test-Path -LiteralPath (Join-Path $out 'Lumina.exe'))) { Get-Content -LiteralPath (Join-Path $work 'pyinstaller.log') -Tail 40; throw 'Packaging failed' }

    Copy-Item -LiteralPath (Join-Path $root '友享版说明.txt') -Destination (Join-Path $out '使用说明.txt') -Force
    Copy-Item -LiteralPath (Join-Path $root 'MCP接入.md') -Destination (Join-Path $out 'MCP接入.md') -Force
    if (-not (Test-Path -LiteralPath $work -PathType Container)) { New-Item -ItemType Directory -Force -Path $work | Out-Null }

    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $items = @(
        (Get-Item -LiteralPath (Join-Path $out 'Lumina.exe')),
        (Get-Item -LiteralPath (Join-Path $out '使用说明.txt')),
        (Get-Item -LiteralPath (Join-Path $out 'MCP接入.md'))
    )
    foreach ($source in $sources) {
        $notice = Join-Path $out "词典许可-LICENSE.$source.txt"
        Copy-Item -LiteralPath (Join-Path $root "lexicon\LICENSE.$source") -Destination $notice -Force
        $items += Get-Item -LiteralPath $notice
    }
    # Antivirus may briefly inspect the freshly written EXE; retry opening it.
    $packed = $false
    for ($attempt = 1; $attempt -le 8 -and -not $packed; $attempt++) {
        if (Test-Path -LiteralPath $zip) { Remove-Item -LiteralPath $zip -Force }
        $archive = $null
        try {
            $archive = [System.IO.Compression.ZipFile]::Open($zip, 'Create')
            foreach ($item in $items) {
                [System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile(
                    $archive, $item.FullName, $item.Name,
                    [System.IO.Compression.CompressionLevel]::Optimal
                ) | Out-Null
            }
            $archive.Dispose()
            $archive = $null
            $packed = $true
        } catch {
            if ($archive) { $archive.Dispose() }
            if ($attempt -eq 8) { throw }
            Start-Sleep -Milliseconds (400 * $attempt)
        }
    }
    if (-not $packed -or (Get-Item -LiteralPath $zip).Length -lt 10MB) { throw 'ZIP packaging failed' }
    $exeSize = [math]::Round($items[0].Length / 1MB, 1)
    $zipSize = [math]::Round((Get-Item -LiteralPath $zip).Length / 1MB, 1)
    Write-Host "Built $out\Lumina.exe ($exeSize MiB)"
    Write-Host "Built $zip ($zipSize MiB)"
} finally {
    $env:PYTHONUTF8 = $oldUtf8
    Pop-Location
}
