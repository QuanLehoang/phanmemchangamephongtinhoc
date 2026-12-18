$ErrorActionPreference = 'Stop'
$repoRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..'))
$source = Join-Path $repoRoot 'frontend\assets\logo-thcskl.png'
$iconDir = Join-Path $repoRoot 'apps\admin-desktop\src-tauri\icons'
New-Item -ItemType Directory -Force -Path $iconDir | Out-Null

Add-Type -AssemblyName System.Drawing
$drawingAssembly = [System.Drawing.Bitmap].Assembly.Location
$drawingPrimitivesAssembly = [System.Drawing.Color].Assembly.Location
$drawingNativeAssemblies = @(Get-ChildItem (Split-Path $drawingAssembly) -Filter 'System.Private.Windows.*.dll' | ForEach-Object FullName)
if (-not ($drawingNativeAssemblies | Where-Object { [IO.Path]::GetFileName($_) -eq 'System.Private.Windows.GdiPlus.dll' })) {
  throw "Không tìm thấy assembly System.Private.Windows.GdiPlus.dll cạnh System.Drawing.Common.dll."
}
$drawingReferences = @($drawingAssembly, $drawingPrimitivesAssembly) + $drawingNativeAssemblies
Add-Type -TypeDefinition @'
using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;

public static class SchoolIconBuilder {
  static Bitmap Render(string source, int size) {
    var input = new Bitmap(source);
    var output = new Bitmap(size, size, PixelFormat.Format32bppArgb);
    using (var g = Graphics.FromImage(output)) {
      g.Clear(Color.White);
      g.InterpolationMode = InterpolationMode.HighQualityBicubic;
      g.SmoothingMode = SmoothingMode.HighQuality;
      g.PixelOffsetMode = PixelOffsetMode.HighQuality;
      g.DrawImage(input, 0, 0, size, size);
    }
    input.Dispose();
    return output;
  }

  public static void WritePng(string source, string output, int size) {
    using (var image = Render(source, size)) image.Save(output, ImageFormat.Png);
  }

  public static void WriteIco(string source, string output, int size) {
    using (var image = Render(source, size)) {
      var rect = new Rectangle(0, 0, size, size);
      var data = image.LockBits(rect, ImageLockMode.ReadOnly, PixelFormat.Format32bppArgb);
      var pixels = new byte[size * size * 4];
      var row = new byte[Math.Abs(data.Stride)];
      for (int y = 0; y < size; y++) {
        IntPtr rowPtr = IntPtr.Add(data.Scan0, y * data.Stride);
        Marshal.Copy(rowPtr, row, 0, row.Length);
        int destY = size - 1 - y;
        Buffer.BlockCopy(row, 0, pixels, destY * size * 4, size * 4);
      }
      image.UnlockBits(data);

      int maskStride = ((size + 31) / 32) * 4;
      var mask = new byte[maskStride * size];
      int imageBytes = 40 + pixels.Length + mask.Length;
      using (var stream = new FileStream(output, FileMode.Create, FileAccess.Write))
      using (var writer = new BinaryWriter(stream)) {
        writer.Write((ushort)0); writer.Write((ushort)1); writer.Write((ushort)1);
        writer.Write((byte)(size == 256 ? 0 : size)); writer.Write((byte)(size == 256 ? 0 : size));
        writer.Write((byte)0); writer.Write((byte)0); writer.Write((ushort)1); writer.Write((ushort)32);
        writer.Write(imageBytes); writer.Write(22);
        writer.Write(40); writer.Write(size); writer.Write(size * 2); writer.Write((ushort)1); writer.Write((ushort)32);
        writer.Write(0); writer.Write(pixels.Length + mask.Length); writer.Write(0); writer.Write(0); writer.Write(0); writer.Write(0);
        writer.Write(pixels); writer.Write(mask);
      }
    }
  }
}
'@ -ReferencedAssemblies $drawingReferences

[SchoolIconBuilder]::WritePng($source, (Join-Path $iconDir 'icon.png'), 32)
[SchoolIconBuilder]::WritePng($source, (Join-Path $iconDir '128x128.png'), 128)
[SchoolIconBuilder]::WritePng($source, (Join-Path $iconDir '128x128@2x.png'), 256)
[SchoolIconBuilder]::WriteIco($source, (Join-Path $iconDir 'icon.ico'), 256)
Write-Host "Đã tạo icon Windows từ logo THCSKL tại $iconDir"
