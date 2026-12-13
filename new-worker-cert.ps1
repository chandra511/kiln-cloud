<#
.SYNOPSIS
Creates the TLS certificate the worker HTTPS gateway (compute-gateway.cjs) needs, so other devices
on your private network can connect to Kiln.

.DESCRIPTION
Creates a private certificate authority (CA) and uses it to sign a certificate for this computer's
private IPv4 address. The CA's private key is deleted afterwards, so the CA can never sign anything
else. Writes to .kiln-local\certs (excluded from git):

  kiln-worker.pfx               Gateway certificate and private key. Keep it on this computer.
  kiln-worker-pfx-password.txt  Password for the PFX file.
  kiln-worker-ca.pem            Public CA certificate for Node.js devices (NODE_EXTRA_CA_CERTS).
  kiln-worker-ca.cer            Same CA certificate for phones and for the Windows or macOS trust store.

.EXAMPLE
.\new-worker-cert.ps1
.EXAMPLE
.\new-worker-cert.ps1 -Address 192.168.1.20 -Force
#>
[CmdletBinding()]
param(
    # Private IPv4 address that devices will open. By default, the address of the connected adapter.
    [string]$Address,

    # How long the certificates stay valid.
    [ValidateRange(1, 825)]
    [int]$Days = 397,

    # Folder for the certificate files. By default, .kiln-local\certs in the project.
    [string]$OutputPath,

    # Replace certificates created earlier.
    [switch]$Force
)
$ErrorActionPreference = 'Stop'

function Test-PrivateIPv4([string]$Text) {
    $parsed = $null
    if (-not [System.Net.IPAddress]::TryParse($Text, [ref]$parsed) -or
        $parsed.AddressFamily -ne [System.Net.Sockets.AddressFamily]::InterNetwork -or
        $parsed.ToString() -ne $Text) { return $false }
    $bytes = $parsed.GetAddressBytes()
    return $bytes[0] -eq 10 -or ($bytes[0] -eq 172 -and $bytes[1] -ge 16 -and $bytes[1] -le 31) -or
        ($bytes[0] -eq 192 -and $bytes[1] -eq 168)
}

if (-not $Address) {
    $Address = Get-NetIPConfiguration |
        Where-Object { $_.IPv4DefaultGateway -and $_.NetAdapter.Status -eq 'Up' } |
        ForEach-Object { $_.IPv4Address.IPAddress } |
        Where-Object { Test-PrivateIPv4 $_ } |
        Select-Object -First 1
    if (-not $Address) { throw 'No connected network adapter has a private IPv4 address. Pass -Address.' }
}
if (-not (Test-PrivateIPv4 $Address)) { throw 'Use a private IPv4 address, such as 192.168.1.20.' }

$folder = if ($OutputPath) { $OutputPath } else { Join-Path $PSScriptRoot '.kiln-local\certs' }
$pfxPath = Join-Path $folder 'kiln-worker.pfx'
$passwordPath = Join-Path $folder 'kiln-worker-pfx-password.txt'
$pemPath = Join-Path $folder 'kiln-worker-ca.pem'
$cerPath = Join-Path $folder 'kiln-worker-ca.cer'
if (-not $Force -and (Test-Path -LiteralPath $pfxPath)) {
    throw "Certificates already exist in $folder. Pass -Force to replace them. Devices must then trust the new CA."
}
New-Item -ItemType Directory -Force -Path $folder | Out-Null

$notAfter = (Get-Date).AddDays($Days)
$ca = $null
$server = $null
try {
    $ca = New-SelfSignedCertificate -Subject "CN=Kiln Workshop Local CA ($env:COMPUTERNAME)" `
        -CertStoreLocation Cert:\CurrentUser\My -KeyAlgorithm RSA -KeyLength 2048 -HashAlgorithm SHA256 `
        -KeyUsage CertSign, CRLSign, DigitalSignature -KeyExportPolicy NonExportable -NotAfter $notAfter.AddDays(1) `
        -TextExtension @('2.5.29.19={critical}{text}ca=1&pathlength=0')
    $server = New-SelfSignedCertificate -Subject "CN=$Address" -Signer $ca `
        -CertStoreLocation Cert:\CurrentUser\My -KeyAlgorithm RSA -KeyLength 2048 -HashAlgorithm SHA256 `
        -KeyUsage DigitalSignature, KeyEncipherment -KeyExportPolicy Exportable -NotAfter $notAfter `
        -TextExtension @("2.5.29.17={text}IPAddress=$Address", '2.5.29.37={text}1.3.6.1.5.5.7.3.1', '2.5.29.19={text}ca=0')

    $bytes = [byte[]]::new(24)
    [System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
    $password = [Convert]::ToBase64String($bytes).TrimEnd('=').Replace('+', '-').Replace('/', '_')
    # AES-256 keeps the file readable by Node.js 17+, whose OpenSSL rejects the older PFX ciphers.
    Export-PfxCertificate -Cert $server -FilePath $pfxPath -CryptoAlgorithmOption AES256_SHA256 `
        -Password (ConvertTo-SecureString $password -AsPlainText -Force) | Out-Null
    [System.IO.File]::WriteAllText($passwordPath, $password)

    [System.IO.File]::WriteAllBytes($cerPath, $ca.RawData)
    $base64 = [Convert]::ToBase64String($ca.RawData, [Base64FormattingOptions]::InsertLineBreaks)
    [System.IO.File]::WriteAllText($pemPath, "-----BEGIN CERTIFICATE-----`n$($base64 -replace "`r`n", "`n")`n-----END CERTIFICATE-----`n")
} finally {
    # Nothing stays in the certificate store. Deleting the CA key means it can sign nothing else.
    foreach ($cert in @($server, $ca)) {
        if ($cert) { Remove-Item -LiteralPath "Cert:\CurrentUser\My\$($cert.Thumbprint)" -DeleteKey -ErrorAction SilentlyContinue }
    }
}

$relative = if ($OutputPath) { $folder } else { '.\.kiln-local\certs' }
Write-Host ''
Write-Host "Created a certificate for $Address, valid until $($notAfter.ToString('yyyy-MM-dd'))." -ForegroundColor Green
Write-Host "Files are in $folder"
Write-Host ''
Write-Host '1. On this computer, start Kiln with the worker address (add -RelayLanAddress auto to share instance pages):'
Write-Host "   .\serve.ps1 -WorkerUrl 'https://${Address}:8768/compute-worker.html' -RelayLanAddress auto"
Write-Host ''
Write-Host '2. In a second terminal on this computer, start the gateway (use your workshop port):'
Write-Host "   `$env:KILN_WORKER_PFX_PASSWORD = Get-Content $relative\kiln-worker-pfx-password.txt"
Write-Host "   node compute-gateway.cjs --bind $Address --port 8768 --pfx $relative\kiln-worker.pfx --workshop-port 8765"
Write-Host ''
Write-Host '3. Copy kiln-worker-ca.pem to the other computer. Never copy the .pfx or password files.'
Write-Host '   On that computer, point Node.js at the CA and start the agent:'
Write-Host "   `$env:NODE_EXTRA_CA_CERTS = 'C:\path\to\kiln-worker-ca.pem'"
Write-Host "   node compute-desktop.cjs --url https://${Address}:8768 --name `"Laptop`" --kind laptop --slots 1 --host-instances"
Write-Host ''
Write-Host 'For a phone browser, install kiln-worker-ca.cer as a trusted certificate, then open the worker address.'
Write-Host 'Windows may ask to allow Node.js on private networks the first time the gateway starts. Allow it.'
