# Claude 로고 오른쪽 위에 '+' 배지를 얹은 앱 아이콘을 만든다.
#
# 구성
#   - 로고는 캔버스의 90% 크기로 왼쪽 아래에 붙이고, 비워둔 오른쪽 위에 배지를 놓는다.
#     로고를 더 키우면 배지가 별 모양을 파고들고, 더 줄이면 아이콘 전체가 작아 보인다.
#   - 배지 둘레는 색 테두리가 아니라 '투명하게 파낸 띠'다. 어떤 배경 위에 올려도
#     그 배경이 그대로 비쳐서 배지가 로고에서 떠 보인다.
#   - '+'는 두 개가 아니라 하나만 넣는다. 하나면 획을 두껍게 그릴 수 있어서
#     16px 트레이 크기에서도 십자 형태가 남는다 ('++'는 그 크기에서 뭉갠다).
#
# 만드는 방법
#   투명 띠는 로고를 그릴 때 배지보다 큰 원을 클리핑으로 제외해서 만든다.
#   클리핑 경계는 안티에일리어싱이 안 먹어 계단이 지므로, 4배 크기로 그린 뒤 줄인다.
#   파낸 자리를 그냥 두면 ARGB(0,0,0,0)이라 축소할 때 가장자리가 거뭇해지므로
#   캔버스를 미리 '알파 0짜리 주황'으로 채워 색 번짐을 막는다.
#
# 베이스 로고는 설치된 Claude MSIX 패키지 자산에서 가져온다. 패키지 경로에는 버전이
# 박혀 있으므로 Get-AppxPackage로 매번 찾는다.
#
# 결과: build\icon.ico (16~256px 멀티사이즈) + build\icon.png (256px 미리보기)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing

$outDir = $PSScriptRoot
$icoPath = Join-Path $outDir 'icon.ico'
$pngPath = Join-Path $outDir 'icon.png'

# --- 베이스 로고 찾기 -------------------------------------------------------
$pkg = Get-AppxPackage -Name 'Claude' | Sort-Object Version -Descending | Select-Object -First 1
if (-not $pkg) { throw 'Claude Desktop을 찾을 수 없습니다. 아이콘 베이스를 가져올 수 없습니다.' }

$candidates = @(
  'assets\Square150x150Logo.scale-200.png',
  'assets\Square150x150Logo.png',
  'assets\icon.png'
) | ForEach-Object { Join-Path $pkg.InstallLocation $_ } | Where-Object { Test-Path $_ }

if (-not $candidates) { throw '패키지에서 로고 이미지를 찾지 못했습니다.' }
$basePath = $candidates[0]
Write-Host "베이스 로고: $basePath"

$baseImg = [System.Drawing.Image]::FromFile($basePath)

$ACCENT = [System.Drawing.Color]::FromArgb(201, 100, 66)        # #c96442 Claude 주황
$GHOST  = [System.Drawing.Color]::FromArgb(0, 201, 100, 66)     # 알파 0, 색만 주황

$LOGO_RATIO = 0.90    # 로고가 캔버스에서 차지하는 비율
$GAP_RATIO  = 0.045   # 배지 둘레 투명 띠의 두께
$SUPERSAMPLE = 4      # 클리핑 경계를 부드럽게 하려고 이 배율로 그린 뒤 줄인다

# --- 한 사이즈 렌더링 -------------------------------------------------------
function New-BadgedIcon([int]$S) {
  $SS = $S * $SUPERSAMPLE
  $bmp = New-Object System.Drawing.Bitmap($SS, $SS, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
  $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality

  # 축소할 때 투명 영역 가장자리가 거뭇해지지 않도록 색을 미리 깔아둔다.
  $g.CompositingMode = [System.Drawing.Drawing2D.CompositingMode]::SourceCopy
  $ghost = New-Object System.Drawing.SolidBrush($GHOST)
  $g.FillRectangle($ghost, 0, 0, $SS, $SS)
  $ghost.Dispose()
  $g.CompositingMode = [System.Drawing.Drawing2D.CompositingMode]::SourceOver

  $cx = $SS * 0.775
  $cy = $SS * 0.225
  $r = $SS * 0.205
  $gap = $SS * $GAP_RATIO

  # 배지보다 gap만큼 큰 원을 로고에서 제외하고 그린다 = 그 띠가 투명하게 남는다.
  $cut = New-Object System.Drawing.Drawing2D.GraphicsPath
  $cut.AddEllipse(
    [float]($cx - $r - $gap), [float]($cy - $r - $gap),
    [float](($r + $gap) * 2), [float](($r + $gap) * 2))
  $region = New-Object System.Drawing.Region(New-Object System.Drawing.RectangleF(0, 0, $SS, $SS))
  $region.Exclude($cut)
  $g.Clip = $region

  # 로고는 왼쪽 아래 정렬. 오른쪽 위 여백이 배지 자리가 된다.
  $ls = $SS * $LOGO_RATIO
  $g.DrawImage($baseImg, 0, ($SS - $ls), $ls, $ls)

  $g.ResetClip()
  $region.Dispose(); $cut.Dispose()

  # 배지 본체
  $rect = New-Object System.Drawing.RectangleF(($cx - $r), ($cy - $r), ($r * 2), ($r * 2))
  $fill = New-Object System.Drawing.SolidBrush($ACCENT)
  $g.FillEllipse($fill, $rect)
  $fill.Dispose()

  # '+'는 글꼴 대신 사각형 두 개로 그린다. 작은 크기에서 글꼴보다 훨씬 또렷하다.
  $t = $SS * 0.052   # 획 두께
  $L = $SS * 0.20    # 획 길이
  $plus = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::White)
  $g.FillRectangle($plus, [float]($cx - $L / 2), [float]($cy - $t / 2), [float]$L, [float]$t)
  $g.FillRectangle($plus, [float]($cx - $t / 2), [float]($cy - $L / 2), [float]$t, [float]$L)
  $plus.Dispose()
  $g.Dispose()

  # 최종 크기로 축소
  $out = New-Object System.Drawing.Bitmap($S, $S, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $og = [System.Drawing.Graphics]::FromImage($out)
  $og.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $og.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
  $og.DrawImage($bmp, 0, 0, $S, $S)
  $og.Dispose(); $bmp.Dispose()
  return $out
}

# --- 멀티사이즈 ICO 작성 ----------------------------------------------------
# ICO는 헤더 + 디렉터리 엔트리 + 이미지 데이터의 단순한 컨테이너다.
# Vista 이후로는 각 엔트리를 PNG로 그대로 넣을 수 있어서 직접 조립한다.
$sizes = @(16, 24, 32, 48, 64, 128, 256)
$images = @()

foreach ($s in $sizes) {
  $bmp = New-BadgedIcon $s
  $ms = New-Object System.IO.MemoryStream
  $bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
  $images += [PSCustomObject]@{ Size = $s; Bytes = $ms.ToArray() }
  if ($s -eq 256) { $bmp.Save($pngPath, [System.Drawing.Imaging.ImageFormat]::Png) }
  $ms.Dispose(); $bmp.Dispose()
}

$fs = [System.IO.File]::Create($icoPath)
$bw = New-Object System.IO.BinaryWriter($fs)

$bw.Write([UInt16]0)                    # reserved
$bw.Write([UInt16]1)                    # type: 1 = icon
$bw.Write([UInt16]$images.Count)

# 이미지 데이터는 디렉터리 뒤에 이어 붙는다.
$offset = 6 + (16 * $images.Count)
foreach ($img in $images) {
  # 256은 폭/높이 필드에 0으로 적는 것이 규약이다.
  $dim = if ($img.Size -ge 256) { 0 } else { $img.Size }
  $bw.Write([Byte]$dim)                 # width
  $bw.Write([Byte]$dim)                 # height
  $bw.Write([Byte]0)                    # 팔레트 색 수 (트루컬러라 0)
  $bw.Write([Byte]0)                    # reserved
  $bw.Write([UInt16]1)                  # color planes
  $bw.Write([UInt16]32)                 # bits per pixel
  $bw.Write([UInt32]$img.Bytes.Length)
  $bw.Write([UInt32]$offset)
  $offset += $img.Bytes.Length
}
foreach ($img in $images) { $bw.Write($img.Bytes) }

$bw.Flush(); $bw.Dispose(); $fs.Dispose()
$baseImg.Dispose()

Write-Host "생성 완료:"
Write-Host "  $icoPath  ($((Get-Item $icoPath).Length) bytes, $($images.Count)개 사이즈)"
Write-Host "  $pngPath  (미리보기)"
