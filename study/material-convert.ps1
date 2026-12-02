$ErrorActionPreference = 'Stop'

$source = $env:STUDYPET_OFFICE_SOURCE
$destination = $env:STUDYPET_OFFICE_DESTINATION
$format = $env:STUDYPET_OFFICE_FORMAT
$isWord = $format -in @('doc', 'docx')
$office = $null
$document = $null
$wordOptions = $null
$previousWordOptions = @{}
$previousAlerts = $null
$ownsApplication = $false

function Get-OpenXmlStatus($filename, $expectedType) {
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $zip = [IO.Compression.ZipFile]::OpenRead($filename)
    try {
        if ($zip.Entries.Count -gt 15000) { return 5 }
        $xmlSettings = New-Object System.Xml.XmlReaderSettings
        $xmlSettings.DtdProcessing = [Xml.DtdProcessing]::Prohibit
        $xmlSettings.XmlResolver = $null
        $xmlSettings.MaxCharactersInDocument = 2MB
        $foundMain = $false
        $uncompressedSize = 0L
        $names = New-Object 'System.Collections.Generic.HashSet[string]' ([StringComparer]::OrdinalIgnoreCase)

        foreach ($entry in $zip.Entries) {
            $uncompressedSize += $entry.Length
            if ($uncompressedSize -gt 600MB -or !$names.Add($entry.FullName)) { return 5 }

            $isManifest = $entry.FullName -ceq '[Content_Types].xml'
            if (!$isManifest -and !$entry.FullName.EndsWith('.rels', [StringComparison]::OrdinalIgnoreCase)) { continue }
            $stream = $entry.Open()
            try {
                $reader = [Xml.XmlReader]::Create($stream, $xmlSettings)
                try {
                    while ($reader.Read()) {
                        if ($reader.NodeType -ne [Xml.XmlNodeType]::Element) { continue }
                        if ($isManifest) {
                            $type = $reader.GetAttribute('ContentType')
                            if ($reader.LocalName -eq 'Override' -and $type -ceq $expectedType) {
                                $part = $reader.GetAttribute('PartName')
                                $foundMain = $part -and $part.StartsWith('/') -and $null -ne $zip.GetEntry($part.Substring(1))
                            }
                            if ($type -match 'macroEnabled|vbaProject') { return 6 }
                        } elseif ($reader.LocalName -eq 'Relationship' -and $reader.GetAttribute('TargetMode') -ieq 'External') {
                            # Plain hyperlinks only require a click. Do not open linked templates, objects, or media.
                            $type = $reader.GetAttribute('Type')
                            if ($type -cnotin @(
                                'http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink',
                                'http://purl.oclc.org/ooxml/officeDocument/relationships/hyperlink'
                            )) { return 6 }
                        }
                    }
                } finally { $reader.Dispose() }
            } finally { $stream.Dispose() }
        }
        if (!$foundMain) { return 5 }
        return 0
    } finally { $zip.Dispose() }
}

if ($format -notin @('doc', 'docx', 'ppt', 'pptx') -or ![IO.File]::Exists($source) -or
    [IO.File]::Exists($destination)) { exit 5 }

if ($format -in @('docx', 'pptx')) {
    $type = if ($isWord) {
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml'
    } else {
        'application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml'
    }
    try {
        $packageStatus = Get-OpenXmlStatus $source $type
        if ($packageStatus -ne 0) { exit $packageStatus }
    } catch { exit 5 }
}

if (!$isWord) {
    # PowerPoint is a single-instance COM server, unlike Word. Leave an existing session alone.
    $session = [Diagnostics.Process]::GetCurrentProcess().SessionId
    $running = Get-Process -Name POWERPNT -ErrorAction SilentlyContinue |
        Where-Object { $_.SessionId -eq $session }
    if ($running) { exit 3 }
}

$result = 2
try {
    $progId = if ($isWord) { 'Word.Application' } else { 'PowerPoint.Application' }
    try { $office = New-Object -ComObject $progId } catch { exit 4 }

    if (!$isWord -and ($office.Presentations.Count -ne 0 -or $office.ProtectedViewWindows.Count -ne 0 -or
        $office.Windows.Count -ne 0)) { exit 3 }
    $ownsApplication = $true
    $previousAlerts = $office.DisplayAlerts

    if ($isWord) {
        $office.DisplayAlerts = 0 # wdAlertsNone
        $wordOptions = $office.Options
        foreach ($setting in @('UpdateLinksAtOpen', 'UpdateLinksAtPrint', 'UpdateFieldsAtPrint')) {
            $previousWordOptions[$setting] = $wordOptions.$setting
            $wordOptions.$setting = $false
        }
    } else {
        $office.DisplayAlerts = 1 # ppAlertsNone
    }

    $previousSecurity = $office.AutomationSecurity
    try {
        $office.AutomationSecurity = 3 # msoAutomationSecurityForceDisable
        if ($isWord) {
            $missing = [Type]::Missing
            $password = [Guid]::NewGuid().ToString('N').Substring(0, 15)
            # Read only, never enter the recent-files list, and use a nonempty password to avoid a prompt.
            $document = $office.Documents.OpenNoRepairDialog($source, $false, $true, $false, $password,
                $missing, $false, $password, $missing, $missing, $missing, $false)
        } else {
            # Read only, clone in memory, no window, no repair.
            $document = $office.Presentations.Open2007($source, -1, -1, 0, 0)
        }
    } finally { $office.AutomationSecurity = $previousSecurity }

    if ($isWord) { $document.ExportAsFixedFormat($destination, 17) } # wdExportFormatPDF
    else { $document.SaveAs($destination, 32) } # ppSaveAsPDF
    if ([IO.File]::Exists($destination)) { $result = 0 }
} catch {
    # The caller translates stable exit codes. Native Office errors may contain private filenames.
} finally {
    if ($null -ne $document) {
        try {
            if ($isWord) { $document.Close(0) } # wdDoNotSaveChanges
            else { $document.Saved = -1; $document.Close() }
        } catch {}
        [void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($document)
    }
    if ($null -ne $wordOptions) {
        foreach ($setting in $previousWordOptions.Keys) {
            try { $wordOptions.$setting = $previousWordOptions[$setting] } catch {}
        }
        [void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($wordOptions)
    }
    if ($null -ne $office) {
        if ($null -ne $previousAlerts) {
            try { $office.DisplayAlerts = $previousAlerts } catch {}
        }
        if ($ownsApplication) {
            try {
                if ($isWord -and $office.Documents.Count -eq 0 -and $office.ProtectedViewWindows.Count -eq 0) {
                    $office.Quit(0)
                } elseif (!$isWord -and $office.Presentations.Count -eq 0 -and
                    $office.ProtectedViewWindows.Count -eq 0 -and $office.Windows.Count -eq 0) {
                    $office.Quit()
                }
            } catch {}
        }
        [void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($office)
    }
}
exit $result
