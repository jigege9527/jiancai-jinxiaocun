param([switch]$Check, [string]$ProofPath)
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)

Add-Type -AssemblyName System.Drawing
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class ThreePartDevice {
    [DllImport("gdi32.dll")]
    public static extern int GetDeviceCaps(IntPtr hdc, int index);
}
'@

function Get-PaperGeometry($Graphics) {
    $dc = $Graphics.GetHdc()
    try {
        $dpiX = [ThreePartDevice]::GetDeviceCaps($dc, 88)
        $dpiY = [ThreePartDevice]::GetDeviceCaps($dc, 90)
        if ($dpiX -le 0 -or $dpiY -le 0) { throw 'Cannot read printer resolution.' }
        [pscustomobject]@{
            Width = [ThreePartDevice]::GetDeviceCaps($dc, 110) * 25.4 / $dpiX
            Height = [ThreePartDevice]::GetDeviceCaps($dc, 111) * 25.4 / $dpiY
            OffsetX = [ThreePartDevice]::GetDeviceCaps($dc, 112) * 25.4 / $dpiX
            OffsetY = [ThreePartDevice]::GetDeviceCaps($dc, 113) * 25.4 / $dpiY
            PrintableWidth = [ThreePartDevice]::GetDeviceCaps($dc, 8) * 25.4 / $dpiX
            PrintableHeight = [ThreePartDevice]::GetDeviceCaps($dc, 10) * 25.4 / $dpiY
        }
    } finally {
        $Graphics.ReleaseHdc($dc)
    }
}

function Assert-PaperGeometry($Geometry) {
    if ([math]::Abs($Geometry.Width - 210) -gt 0.8 -or [math]::Abs($Geometry.Height - 93) -gt 0.8) {
        throw ('Paper mismatch: {0:0.0} x {1:0.0} mm' -f $Geometry.Width, $Geometry.Height)
    }
}

function Draw-ThreePartPage($Graphics, $Page, $Pen, $Format) {
    foreach ($cell in $Page.cells) {
        $Graphics.DrawRectangle($Pen, [single]$cell.x, [single]$cell.y, [single]$cell.w, [single]$cell.h)
    }
    foreach ($run in $Page.text) {
        $style = if ($run.bold) { [System.Drawing.FontStyle]::Bold } else { [System.Drawing.FontStyle]::Regular }
        $font = [System.Drawing.Font]::new('SimSun', [single]$run.size, $style, [System.Drawing.GraphicsUnit]::Millimeter)
        try {
            $point = [System.Drawing.PointF]::new([single]$run.x, [single]$run.y)
            $Graphics.DrawString([string]$run.value, $font, [System.Drawing.Brushes]::Black, $point, $Format)
        } finally { $font.Dispose() }
    }
}

$document = [System.Drawing.Printing.PrintDocument]::new()
try {
    $document.PrinterSettings.PrinterName = 'Jolimark 24-pin printer'
    if (!$document.PrinterSettings.IsValid) { throw 'Jolimark 24-pin printer is unavailable.' }
    $document.PrinterSettings.Copies = 1
    $document.PrinterSettings.PrintToFile = $false
    $document.PrintController = [System.Drawing.Printing.StandardPrintController]::new()
    $document.DefaultPageSettings.Landscape = $false
    $document.DefaultPageSettings.Margins = [System.Drawing.Printing.Margins]::new(0, 0, 0, 0)
    $paper = $document.PrinterSettings.PaperSizes | Where-Object {
        [math]::Abs($_.Width * 0.254 - 210) -lt 0.4 -and [math]::Abs($_.Height * 0.254 - 93) -lt 0.4
    } | Select-Object -First 1
    if (!$paper) { $paper = [System.Drawing.Printing.PaperSize]::new('210 x 93 mm', 827, 366) }
    $document.DefaultPageSettings.PaperSize = $paper
    $measurement = $document.PrinterSettings.CreateMeasurementGraphics($document.DefaultPageSettings)
    try { $geometry = Get-PaperGeometry $measurement }
    finally { $measurement.Dispose() }
    Assert-PaperGeometry $geometry
    if ($Check) {
        $geometry | ConvertTo-Json -Compress
        exit 0
    }

    $job = [Console]::In.ReadToEnd() | ConvertFrom-Json
    $format = [System.Drawing.StringFormat]::GenericTypographic.Clone()
    $pen = [System.Drawing.Pen]::new([System.Drawing.Color]::Black, 0.25)
    if ($ProofPath) {
        $bitmap = [System.Drawing.Bitmap]::new(1050, 465)
        $bitmap.SetResolution(127,127)
        $preview = [System.Drawing.Graphics]::FromImage($bitmap)
        try {
            $preview.Clear([System.Drawing.Color]::White)
            $preview.PageUnit = [System.Drawing.GraphicsUnit]::Millimeter
            Draw-ThreePartPage $preview $job.pages[0] $pen $format
            $bitmap.Save($ProofPath, [System.Drawing.Imaging.ImageFormat]::Png)
            exit 0
        } finally {
            $preview.Dispose()
            $bitmap.Dispose()
            $pen.Dispose()
            $format.Dispose()
        }
    }
    foreach ($page in $job.pages) {
        foreach ($element in @($page.cells) + @($page.text)) {
            if ($element.x -lt $geometry.OffsetX - 0.25 -or $element.y -lt $geometry.OffsetY - 0.25 -or
                $element.x + $element.w -gt $geometry.OffsetX + $geometry.PrintableWidth + 0.25 -or
                $element.y + $element.h -gt $geometry.OffsetY + $geometry.PrintableHeight + 0.25) {
                throw 'The page exceeds the printable area.'
            }
        }
    }
    $state = @{ Page = 0; Printed = 0 }
    $document.DocumentName = $job.name
    $document.add_PrintPage({
        param($sender, $eventArgs)
        $graphics = $eventArgs.Graphics
        try { Assert-PaperGeometry (Get-PaperGeometry $graphics) }
        catch { $eventArgs.Cancel = $true; throw }
        $graphics.PageUnit = [System.Drawing.GraphicsUnit]::Millimeter
        $graphics.TranslateTransform(-$geometry.OffsetX, -$geometry.OffsetY)
        Draw-ThreePartPage $graphics $job.pages[$state.Page] $pen $format
        $state.Printed++
        $state.Page++
        $eventArgs.HasMorePages = $state.Page -lt $job.pages.Count
    })
    try {
        $document.Print()
        if ($state.Printed -ne $job.pages.Count) { throw 'Some pages were not sent to the print queue.' }
        '{"ok":true}'
    } finally {
        $pen.Dispose()
        $format.Dispose()
    }
} finally {
    $document.Dispose()
}
