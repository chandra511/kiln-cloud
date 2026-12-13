[CmdletBinding()]
param([ValidateRange(1024, 65535)][int]$Port = 8786)

$ErrorActionPreference = 'Stop'
$testRootParent = [IO.Path]::GetFullPath([IO.Path]::GetTempPath())
$testPath = Join-Path $testRootParent ("kiln-projects-test-" + [guid]::NewGuid().ToString('N'))
$repoPath = Split-Path $PSScriptRoot -Parent
$server = $null
$client = $null
$origin = "http://127.0.0.1:$Port"
$prefix = '/api/projects/v1/'

function Assert-ProjectCheck {
    param([bool]$Condition, [string]$Message)
    if (-not $Condition) { throw $Message }
}

function Send-ProjectCheck {
    param([string]$Path, [hashtable]$Body, [string]$Token, [string]$ForeignOrigin)

    $method = if ($null -eq $Body) { [Net.Http.HttpMethod]::Get } else { [Net.Http.HttpMethod]::Post }
    $request = [Net.Http.HttpRequestMessage]::new($method, "$origin$Path")
    try {
        if ($Token) { $request.Headers.Authorization = [Net.Http.Headers.AuthenticationHeaderValue]::new('Bearer', $Token) }
        if ($ForeignOrigin) { [void]$request.Headers.TryAddWithoutValidation('Origin', $ForeignOrigin) }
        if ($null -ne $Body) {
            $json = ConvertTo-Json -InputObject $Body -Depth 8 -Compress
            $request.Content = [Net.Http.StringContent]::new($json, [Text.Encoding]::UTF8, 'application/json')
        }
        $response = $client.SendAsync($request).GetAwaiter().GetResult()
        try {
            $bodyText = $response.Content.ReadAsStringAsync().GetAwaiter().GetResult()
            $result = if ($bodyText) { ConvertFrom-Json -InputObject $bodyText } else { $null }
            return @{ status = [int]$response.StatusCode; data = $result }
        }
        finally { $response.Dispose() }
    }
    finally { $request.Dispose() }
}

function Check-ProjectAction {
    param([string]$Action, [hashtable]$Body, [string]$Token, [int]$Expected = 200)
    $reply = Send-ProjectCheck ($prefix + $Action) $Body $Token
    Assert-ProjectCheck ($reply.status -eq $Expected) "Project action '$Action' returned $($reply.status); expected $Expected."
    return $reply.data
}

function Start-ProjectTestServer {
    $arguments = @(
        '-NoProfile', '-ExecutionPolicy', 'RemoteSigned', '-File', ('"{0}"' -f (Join-Path $repoPath 'serve.ps1')),
        '-Port', $Port,
        '-ProjectsStatePath', ('"{0}"' -f (Join-Path $testPath 'projects.json')),
        '-StagingStatePath', ('"{0}"' -f (Join-Path $testPath 'staging.json')),
        '-ComputeStatePath', ('"{0}"' -f (Join-Path $testPath 'compute.json'))
    )
    $start = @{
        FilePath = (Get-Process -Id $PID).Path
        ArgumentList = $arguments
        WindowStyle = 'Hidden'
        PassThru = $true
        RedirectStandardOutput = Join-Path $testPath 'server.out'
        RedirectStandardError = Join-Path $testPath 'server.err'
    }
    $script:server = Start-Process @start
    for ($attempt = 0; $attempt -lt 60; $attempt++) {
        if ($server.HasExited) {
            $failure = Get-Content -LiteralPath (Join-Path $testPath 'server.err') -Tail 12
            throw "Isolated project server exited. $failure"
        }
        try {
            $status = Send-ProjectCheck ($prefix + 'actors')
            if ($status.status -eq 200 -and (Test-Path -LiteralPath (Join-Path $testPath 'projects.json'))) { return }
        }
        catch [Net.Http.HttpRequestException] {}
        Start-Sleep -Milliseconds 125
    }
    throw 'Isolated project server did not start.'
}

function Stop-ProjectTestServer {
    if ($server -and -not $server.HasExited) {
        Stop-Process -InputObject $server
        [void]$server.WaitForExit(5000)
    }
    if ($server) { $server.Dispose() }
    $script:server = $null
}

Add-Type -AssemblyName System.Net.Http
try {
    [void][IO.Directory]::CreateDirectory($testPath)
    $handler = [Net.Http.HttpClientHandler]::new()
    $handler.UseProxy = $false
    $client = [Net.Http.HttpClient]::new($handler)
    $client.Timeout = [TimeSpan]::FromSeconds(5)
    Start-ProjectTestServer

    $roles = Check-ProjectAction 'actors'
    Assert-ProjectCheck ($roles.actors.Count -eq 3 -and $roles.regions.Count -eq 8) 'The training actors or fictional regions are missing.'
    $sandbox = @{ projectId = 'sandbox'; region = 'cedar-reach' }
    $staging = @{ projectId = 'staging'; region = 'cedar-reach' }
    [void](Check-ProjectAction 'overview' $sandbox $null 401)
    $originDenied = Send-ProjectCheck ($prefix + 'session') @{ actorId = 'developer' } -ForeignOrigin 'https://outside.invalid'
    Assert-ProjectCheck ($originDenied.status -eq 403) 'A foreign Origin opened a project session.'

    $developer = (Check-ProjectAction 'session' @{ actorId = 'developer' }).token
    $approver = (Check-ProjectAction 'session' @{ actorId = 'approver' }).token
    $operator = (Check-ProjectAction 'session' @{ actorId = 'operator' }).token

    $create = $sandbox + @{ name = 'integration-vault'; requestKey = 'create-integration-vault-01' }
    $creation = Check-ProjectAction 'vault/create' $create $developer 201
    $vaultId = $creation.vault.id
    Assert-ProjectCheck ([bool]$vaultId) 'Creating a vault did not return a stable resource ID.'

    $target = $sandbox + @{ vaultId = $vaultId }
    $probe = Check-ProjectAction 'vault/get' $target $approver 403
    Assert-ProjectCheck (-not $probe.vault) 'Project denial disclosed the target vault.'
    $writeDenial = Check-ProjectAction 'vault/create' ($staging + @{ name = 'denied-vault'; requestKey = 'denied-by-reader-role-01' }) $approver 403
    Assert-ProjectCheck ([bool]$writeDenial.requestId) 'A role denial lacked a request ID.'
    [void](Check-ProjectAction 'vault/get' ($staging + @{ vaultId = $vaultId }) $operator 404)
    Assert-ProjectCheck ((Check-ProjectAction 'overview' $staging $approver).wallet.balance -eq 1000) 'The Staging wallet unexpectedly changed.'

    $labels = $target + @{ expectedVersion = $creation.vault.version; labels = @{ owner = 'practice' }; requestKey = 'set-integration-labels-01' }
    $labelled = Check-ProjectAction 'vault/update' $labels $developer
    Assert-ProjectCheck ($labelled.vault.labels.owner -ceq 'practice') 'Updating labels did not persist.'
    [void](Check-ProjectAction 'vault/update' ($target + @{
        expectedVersion = $creation.vault.version
        labels = @{ owner = 'stale' }
        requestKey = 'stale-integration-labels-01'
    }) $developer 409)

    $objectKey = 'incoming/sample.txt'
    $content = 'Kiln practice content <sample>'
    $write = $target + @{ key = $objectKey; content = $content; requestKey = 'write-integration-object-01' }
    $firstWrite = Check-ProjectAction 'object/put' $write $developer
    Assert-ProjectCheck ($firstWrite.wallet.balance -eq 999 -and $firstWrite.wallet.spent -eq 1) 'The object write did not debit exactly one Brick.'
    $item = Check-ProjectAction 'object/get' ($target + @{ key = $objectKey }) $operator
    Assert-ProjectCheck ($item.object.content -ceq $content) 'The operator could not read the exact object content.'
    [void](Check-ProjectAction 'vault/delete' ($target + @{
        expectedVersion = $firstWrite.vault.version
        requestKey = 'delete-nonempty-integration-01'
    }) $developer 409)

    Stop-ProjectTestServer
    Start-ProjectTestServer
    [void](Check-ProjectAction 'overview' $sandbox $developer 401)
    $developer = (Check-ProjectAction 'session' @{ actorId = 'developer' }).token
    $approver = (Check-ProjectAction 'session' @{ actorId = 'approver' }).token
    $operator = (Check-ProjectAction 'session' @{ actorId = 'operator' }).token
    $retryReply = Send-ProjectCheck ($prefix + 'object/put') $write $developer
    $retried = $retryReply.data
    Assert-ProjectCheck ($retryReply.status -in @(200, 201) -and $retried.replayed -and $retried.requestId -ceq $firstWrite.requestId) 'A restarted server did not replay the original object request.'
    $changed = $write.Clone()
    $changed.content = 'different payload'
    [void](Check-ProjectAction 'object/put' $changed $developer 409)
    $view = Check-ProjectAction 'overview' $sandbox $operator
    $charges = @($view.wallet.ledger | Where-Object { $_.delta -lt 0 })
    Assert-ProjectCheck ($view.vaults.Count -eq 1 -and $view.vaults[0].id -ceq $vaultId) 'The vault identity did not survive restart.'
    Assert-ProjectCheck ($view.wallet.balance -eq 999 -and $charges.Count -eq 1 -and $charges[0].requestId -ceq $firstWrite.requestId) 'The Bricks ledger duplicated or lost the original charge.'
    $auditRecords = @($view.audit | Where-Object { $_.requestId -ceq $probe.requestId -and $_.outcome -ceq 'denied' })
    Assert-ProjectCheck ($auditRecords.Count -eq 1) 'A cross-project read denial was missing from the authorized audit view.'
    Assert-ProjectCheck (-not ((ConvertTo-Json -InputObject $view.audit -Depth 6) -like "*$content*")) 'Audit records exposed raw object contents.'

    $removed = Check-ProjectAction 'object/delete' ($target + @{ key = $objectKey; requestKey = 'remove-integration-object-01' }) $developer
    [void](Check-ProjectAction 'vault/delete' ($target + @{
        expectedVersion = $removed.vault.version
        requestKey = 'delete-empty-integration-01'
    }) $developer)
    $afterCleanup = Check-ProjectAction 'overview' $sandbox $operator
    Assert-ProjectCheck ($afterCleanup.vaults.Count -eq 0 -and $afterCleanup.wallet.balance -eq 999) 'Cleanup removed billing history or left the vault in inventory.'

    $legacy = $sandbox + @{ vaults = @(
        @{
            legacyId = 'vault-legacy-21'
            name = 'legacy-artifacts'
            region = 'cedar-reach'
            objects = @(@{ key = 'old/report.txt'; size = 2176 })
        }
    ) }
    $plan = Check-ProjectAction 'import/preview' $legacy $developer
    Assert-ProjectCheck ($plan.canApply -and $plan.entries[0].status -ceq 'create') 'Import preview did not report the new legacy vault.'
    Assert-ProjectCheck ((Check-ProjectAction 'overview' $sandbox $operator).vaults.Count -eq 0) 'Import preview created resource state.'
    [void](Check-ProjectAction 'import/preview' $legacy $approver 403)
    $imported = Check-ProjectAction 'import/apply' ($legacy + @{
        planToken = $plan.planToken
        requestKey = 'adopt-integration-vault-01'
    }) $developer
    $adoptedId = $imported.vaults[0].id
    Assert-ProjectCheck ($imported.imported -eq 1 -and [bool]$adoptedId) 'Import did not return the adopted vault ID.'
    $adopted = Check-ProjectAction 'object/get' ($sandbox + @{ vaultId = $adoptedId; key = 'old/report.txt' }) $operator
    Assert-ProjectCheck ($adopted.object.metadataOnly -and $null -eq $adopted.object.content -and $adopted.object.size -eq 2176) 'Legacy import did not preserve metadata accurately.'
    $secondPlan = Check-ProjectAction 'import/preview' $legacy $developer
    Assert-ProjectCheck ($secondPlan.canApply -and $secondPlan.entries[0].status -ceq 'unchanged' -and $secondPlan.entries[0].vaultId -ceq $adoptedId) 'Repeated import preview did not recognize the adopted source.'
    $sameImport = Check-ProjectAction 'import/apply' ($legacy + @{
        planToken = $secondPlan.planToken
        requestKey = 'adopt-integration-vault-02'
    }) $developer
    $final = Check-ProjectAction 'overview' $sandbox $operator
    Assert-ProjectCheck ($sameImport.unchanged -eq 1 -and $final.vaults.Count -eq 1 -and $final.wallet.balance -eq 999) 'Repeated import duplicated resources or charged Bricks.'

    [void](Check-ProjectAction 'signout' @{} $developer)
    [void](Check-ProjectAction 'overview' $sandbox $developer 401)

    Assert-ProjectCheck ((Send-ProjectCheck '/api/staging/actors').status -eq 200) 'The staging route did not respond.'
    Assert-ProjectCheck ((Send-ProjectCheck '/api/compute/overview').status -eq 200) 'The connected compute route did not respond.'
    Write-Host 'Shared Projects verified with role denials, restart persistence, exactly one Bricks charge, and a repeatable metadata import.'
}
finally {
    if ($client) { $client.Dispose() }
    Stop-ProjectTestServer
    if (Test-Path -LiteralPath $testPath -PathType Container) {
        $resolvedTestPath = (Resolve-Path -LiteralPath $testPath).Path
        $tempPrefix = $testRootParent.TrimEnd('\', '/') + [IO.Path]::DirectorySeparatorChar
        if (-not $resolvedTestPath.StartsWith($tempPrefix, [StringComparison]::OrdinalIgnoreCase) -or
            (Split-Path $resolvedTestPath -Leaf) -cnotmatch '^kiln-projects-test-[a-f0-9]{32}$') {
            throw 'Unexpected isolated test directory.'
        }
        Remove-Item -LiteralPath $resolvedTestPath -Recurse -Force
    }
}
