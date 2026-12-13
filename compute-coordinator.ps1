$script:KilnComputePresets = @(
    @{ id = 'small'; label = 'Small prime count'; limit = 500000; expectedResult = 41538 }
    @{ id = 'standard'; label = 'Standard prime count'; limit = 2000000; expectedResult = 148933 }
    @{ id = 'large'; label = 'Large prime count'; limit = 8000000; expectedResult = 539777 }
)
$script:KilnComputeRangeWorkload = 'prime-range'
$script:KilnComputeHeartbeatSeconds = 5
$script:KilnComputeOnlineSeconds = 35
# A lease lasts this long after the device's latest heartbeat. Heartbeats renew it while the job runs.
$script:KilnComputeLeaseSeconds = 75
# A job that runs longer than this is released even when its device keeps renewing the lease.
$script:KilnComputeMaxRuntimeSeconds = 900
$script:KilnComputeMaxAttempts = 3
$script:KilnComputeMaxDevices = 64
$script:KilnComputeMaxJobs = 400
$script:KilnComputeMaxActiveJobs = 128
$script:KilnComputeMaxStoredDevices = 192
$script:KilnComputeMaxStoredJobs = 1200
$script:KilnComputeMaxPairingCodes = 8
$script:KilnComputeRangeMaxEnd = [long]1000000000000
$script:KilnComputeRangeMaxSpan = [long]1000000000
$script:KilnComputeMaxChunks = 32
# Cross-checked chunks start with two copies on different devices and add copies until two results agree.
$script:KilnComputeMaxReplicas = 4
$script:KilnComputeUtf8 = [System.Text.UTF8Encoding]::new($false, $true)

function New-KilnComputeRandomText {
    param([int]$Size, [switch]$Hex)

    $bytes = New-Object byte[] $Size
    $generator = [System.Security.Cryptography.RandomNumberGenerator]::Create()
    try {
        $generator.GetBytes($bytes)
        if ($Hex) { return [BitConverter]::ToString($bytes).Replace('-', '') }
        return [Convert]::ToBase64String($bytes).TrimEnd('=').Replace('+', '-').Replace('/', '_')
    }
    finally {
        $generator.Dispose()
    }
}

function New-KilnComputeId {
    param([string]$Prefix)

    return $Prefix + '-' + (New-KilnComputeRandomText -Size 8 -Hex).ToLowerInvariant()
}

function Get-KilnComputeDigest {
    param([string]$Value)

    $sha = [System.Security.Cryptography.SHA256]::Create()
    try {
        return [BitConverter]::ToString($sha.ComputeHash($script:KilnComputeUtf8.GetBytes($Value))).Replace('-', '')
    }
    finally {
        $sha.Dispose()
    }
}

function Get-KilnComputeDocument {
    return [pscustomobject]@{
        version = 4
        devices = $script:KilnCompute.Devices.ToArray()
        jobs = $script:KilnCompute.Jobs.ToArray()
        instances = $script:KilnCompute.Instances.ToArray()
    }
}

function Set-KilnComputeDocument {
    param($Document)

    $devices = [System.Collections.Generic.List[object]]::new()
    foreach ($device in $Document.devices) { $devices.Add($device) }
    $jobs = [System.Collections.Generic.List[object]]::new()
    foreach ($job in $Document.jobs) { $jobs.Add($job) }
    $instances = [System.Collections.Generic.List[object]]::new()
    if ($null -ne $Document.instances) { foreach ($instance in $Document.instances) { $instances.Add($instance) } }
    $script:KilnCompute.Devices = $devices
    $script:KilnCompute.Jobs = $jobs
    $script:KilnCompute.Instances = $instances
}

function Test-KilnComputeProjectId {
    param($Value)

    return ($Value -is [string] -and $Value -cmatch '^[a-z][a-z0-9-]{0,62}$')
}

function Add-KilnComputeDefault {
    param($Record, [string]$Name, $Value)

    if (-not $Record.PSObject.Properties[$Name]) {
        Add-Member -InputObject $Record -NotePropertyName $Name -NotePropertyValue $Value
    }
}

function Save-KilnComputeDocument {
    if (-not $script:KilnCompute.StatePath) { return }

    $path = $script:KilnCompute.StatePath
    $directory = [System.IO.Path]::GetDirectoryName($path)
    $scratchName = '.kiln-compute-' + (New-KilnComputeRandomText -Size 12 -Hex) + '.tmp'
    $scratch = Join-Path $directory $scratchName
    $backup = $null
    try {
        $json = (Get-KilnComputeDocument) | ConvertTo-Json -Depth 8 -Compress
        [System.IO.File]::WriteAllText($scratch, $json, $script:KilnComputeUtf8)
        if ([System.IO.File]::Exists($path)) {
            # A named backup avoids an empty backup path under Windows PowerShell.
            $backup = $scratch + '.bak'
            [System.IO.File]::Replace($scratch, $path, $backup)
        }
        else {
            [System.IO.File]::Move($scratch, $path)
        }
    }
    finally {
        if ([System.IO.File]::Exists($scratch)) { [System.IO.File]::Delete($scratch) }
        if ($backup -and [System.IO.File]::Exists($backup)) {
            try { [System.IO.File]::Delete($backup) }
            catch { Write-Verbose 'A local compute state backup could not be cleaned up.' }
        }
    }
}

function Set-KilnComputeChanged {
    if ($null -eq $script:KilnCompute.Checkpoint) {
        $script:KilnCompute.Checkpoint = [pscustomobject]@{
            json = (Get-KilnComputeDocument) | ConvertTo-Json -Depth 8 -Compress
            codes = $script:KilnCompute.Codes.Clone()
        }
    }
}

function Test-KilnComputeRange {
    param($Start, $End)

    if (-not (Test-KilnComputeNumber $Start 0 $script:KilnComputeRangeMaxEnd -Whole) -or
        -not (Test-KilnComputeNumber $End 0 $script:KilnComputeRangeMaxEnd -Whole)) {
        return $false
    }
    return [long]$End -ge [long]$Start
}

function Initialize-ComputeCoordinator {
    param([AllowEmptyString()][string]$StatePath = '')

    $script:KilnCompute = [pscustomobject]@{
        StatePath = if ($StatePath) { [System.IO.Path]::GetFullPath($StatePath) } else { '' }
        Devices = [System.Collections.Generic.List[object]]::new()
        Jobs = [System.Collections.Generic.List[object]]::new()
        Instances = [System.Collections.Generic.List[object]]::new()
        # Command results are kept in memory only, so large outputs never reach the saved state file.
        Commands = [System.Collections.Generic.List[object]]::new()
        Codes = @{}
        Checkpoint = $null
    }
    $path = $script:KilnCompute.StatePath
    if (-not $path) { return }
    [void][System.IO.Directory]::CreateDirectory([System.IO.Path]::GetDirectoryName($path))
    if (-not [System.IO.File]::Exists($path)) { return }

    $file = [System.IO.FileInfo]::new($path)
    if ($file.Length -gt 8388608 -or ($file.Attributes -band [System.IO.FileAttributes]::ReparsePoint)) {
        throw 'The local compute state file is too large or uses an unsupported path.'
    }
    try {
        $document = ConvertFrom-Json -InputObject ([System.IO.File]::ReadAllText($path, $script:KilnComputeUtf8)) -ErrorAction Stop
        if ($document.version -notin @(1, 2, 3, 4) -or $document.devices -isnot [array] -or $document.jobs -isnot [array] -or
            $document.devices.Count -gt $script:KilnComputeMaxStoredDevices -or $document.jobs.Count -gt $script:KilnComputeMaxStoredJobs -or
            ($document.version -eq 4 -and ($document.instances -isnot [array] -or $document.instances.Count -gt $script:KilnInstanceMaxStored))) {
            throw 'Unsupported compute state.'
        }
        foreach ($record in ($document.devices + $document.jobs)) {
            if ($document.version -eq 1) {
                Add-Member -InputObject $record -NotePropertyName projectId -NotePropertyValue $null -Force
            }
            elseif (-not $record.PSObject.Properties['projectId'] -or
                ($null -ne $record.projectId -and -not (Test-KilnComputeProjectId $record.projectId))) {
                throw 'Invalid saved compute scope.'
            }
        }
        Set-KilnComputeDocument $document
        $now = [DateTimeOffset]::UtcNow
        $changed = $false
        foreach ($device in $script:KilnCompute.Devices) {
            if ($device.id -cnotmatch '^dev-[a-fA-F0-9]{16}$' -or $device.tokenDigest -cnotmatch '^[0-9A-F]{64}$') {
                throw 'Invalid saved device.'
            }
            Add-KilnComputeDefault $device 'rejectedResults' 0
            Add-KilnComputeDefault $device 'instanceHost' $null
            $device.connected = $false
        }
        foreach ($instance in $script:KilnCompute.Instances) {
            if (-not (Test-KilnSavedInstance $instance)) { throw 'Invalid saved instance.' }
        }
        foreach ($job in @($script:KilnCompute.Jobs)) {
            # Version 2 and earlier saved only known-answer preset jobs.
            foreach ($name in @('start', 'end', 'batchId', 'chunkIndex', 'chunkCount', 'checkId', 'replica')) {
                Add-KilnComputeDefault $job $name $null
            }
            Add-KilnComputeDefault $job 'verification' 'known-answer'
            if ($job.id -cnotmatch '^job-[a-fA-F0-9]{16}$' -or
                $job.status -cnotin @('queued', 'running', 'checking', 'completed', 'failed', 'cancelled')) {
                throw 'Invalid saved job.'
            }
            if ($job.kind -ceq 'prime-range') {
                if ($job.presetId -cne $script:KilnComputeRangeWorkload -or -not (Test-KilnComputeRange $job.start $job.end) -or
                    ([long]$job.end - [long]$job.start + 1) -gt $script:KilnComputeRangeMaxSpan -or
                    $job.verification -cnotin @('cross-check', 'unverified')) {
                    throw 'Invalid saved range job.'
                }
            }
            else {
                $preset = $script:KilnComputePresets | Where-Object { $_.id -ceq $job.presetId }
                if ($job.kind -cne 'prime-count' -or -not $preset -or $job.limit -ne $preset.limit) {
                    throw 'Invalid saved job.'
                }
            }
            if ($job.status -ceq 'running') {
                Reset-KilnComputeLease $job $now 'The coordinator restarted before the device returned a result.'
                $changed = $true
            }
        }
        if ($changed -or $document.version -ne 4) { Save-KilnComputeDocument }
    }
    catch {
        throw 'The local compute state could not be restored. Its saved file was preserved.'
    }
}

function Test-KilnComputeNumber {
    param($Value, [double]$Minimum, [double]$Maximum, [switch]$Whole)

    if ($Value -isnot [int] -and $Value -isnot [long] -and $Value -isnot [double] -and $Value -isnot [decimal]) {
        return $false
    }
    $number = [double]$Value
    return $number -ge $Minimum -and $number -le $Maximum -and (-not $Whole -or $number -eq [Math]::Floor($number))
}

function Test-KilnComputeLabel {
    param($Value, [int]$Minimum, [int]$Maximum)

    if ($Value -isnot [string]) { return $false }
    $length = $Value.Trim().Length
    return $length -ge $Minimum -and $length -le $Maximum -and $Value -notmatch '[\p{Cc}\p{Cf}]'
}

function New-KilnComputeResponse {
    param([string]$Status, [hashtable]$Data)

    return @{ status = $Status; data = $Data }
}

function Get-KilnComputeJob {
    param([string]$Id, [string]$ProjectId)

    return $script:KilnCompute.Jobs | Where-Object {
        $_.id -ceq $Id -and ([string]$_.projectId) -ceq $ProjectId
    } | Select-Object -First 1
}

function Get-KilnComputeDevice {
    param([string]$Id, [string]$ProjectId)

    return $script:KilnCompute.Devices | Where-Object {
        $_.id -ceq $Id -and ([string]$_.projectId) -ceq $ProjectId
    } | Select-Object -First 1
}

function Get-KilnComputeWorker {
    param([string]$Token)

    if ($Token -cnotmatch '^[A-Za-z0-9_-]{43}$') { return $null }
    $digest = Get-KilnComputeDigest $Token
    return $script:KilnCompute.Devices | Where-Object { $_.tokenDigest -ceq $digest } | Select-Object -First 1
}

function Get-KilnComputeBusySlots {
    param($Device)

    return @($script:KilnCompute.Jobs | Where-Object {
        $_.status -ceq 'running' -and $_.deviceId -ceq $Device.id -and $_.projectId -ceq $Device.projectId
    }).Count
}

function Get-KilnComputeOnline {
    param($Device, [DateTimeOffset]$Now)

    if (-not $Device.connected -or -not $Device.lastSeenAt) { return $false }
    return ([DateTimeOffset]::Parse($Device.lastSeenAt)).AddSeconds($script:KilnComputeOnlineSeconds) -gt $Now
}

function Get-KilnComputePublicDevice {
    param($Device, [DateTimeOffset]$Now)

    return @{
        id = $Device.id
        projectId = $Device.projectId
        name = $Device.name
        kind = $Device.kind
        platform = $Device.platform
        logicalCores = $Device.logicalCores
        memoryGiB = $Device.memoryGiB
        slots = $Device.slots
        busySlots = Get-KilnComputeBusySlots $Device
        online = Get-KilnComputeOnline $Device $Now
        lastSeenAt = $Device.lastSeenAt
        pairedAt = $Device.pairedAt
        rejectedResults = [int]$Device.rejectedResults
        instanceHost = Get-KilnInstanceHostView $Device
    }
}

function Get-KilnComputePublicJob {
    param($Job)

    return @{
        id = $Job.id
        projectId = $Job.projectId
        kind = $Job.kind
        presetId = $Job.presetId
        label = $Job.label
        limit = $Job.limit
        start = $Job.start
        end = $Job.end
        batchId = $Job.batchId
        chunkIndex = $Job.chunkIndex
        chunkCount = $Job.chunkCount
        checkId = $Job.checkId
        replica = $Job.replica
        verification = $Job.verification
        status = $Job.status
        deviceId = $Job.deviceId
        deviceName = $Job.deviceName
        targetDeviceId = $Job.targetDeviceId
        createdAt = $Job.createdAt
        startedAt = $Job.startedAt
        finishedAt = $Job.finishedAt
        leaseExpiresAt = $Job.leaseExpiresAt
        primeCount = $Job.primeCount
        elapsedMs = $Job.elapsedMs
        error = $Job.error
        attempts = $Job.attempts
    }
}

function Reset-KilnComputeLease {
    param($Job, [DateTimeOffset]$Now, [string]$Message)

    $Job.leaseId = $null
    $Job.leaseExpiresAt = $null
    if ($Job.attempts -ge $script:KilnComputeMaxAttempts) {
        $Job.status = 'failed'
        $Job.error = $Message
        $Job.finishedAt = $Now.ToString('o')
        # A copy that cannot finish leaves its chunk short of two results, so the check may need another copy.
        if ($Job.checkId) { Update-KilnComputeCheck $Job.checkId $Job.projectId $Now }
        return
    }
    $Job.status = 'queued'
    $Job.deviceId = $null
    $Job.deviceName = $null
    $Job.startedAt = $null
}

function Clear-KilnComputeExpired {
    param([DateTimeOffset]$Now)

    foreach ($digest in @($script:KilnCompute.Codes.Keys)) {
        if ($script:KilnCompute.Codes[$digest].expiresAt -le $Now) {
            $script:KilnCompute.Codes.Remove($digest)
        }
    }
    Clear-KilnInstanceCommands $Now
    foreach ($job in @($script:KilnCompute.Jobs)) {
        if ($job.status -cne 'running') { continue }
        if ([DateTimeOffset]::Parse($job.leaseExpiresAt) -le $Now) {
            Set-KilnComputeChanged
            Reset-KilnComputeLease $job $Now 'The device stopped renewing its lease before returning a result.'
        }
        elseif ([DateTimeOffset]::Parse($job.startedAt).AddSeconds($script:KilnComputeMaxRuntimeSeconds) -le $Now) {
            Set-KilnComputeChanged
            Reset-KilnComputeLease $job $Now 'The job exceeded the 15-minute runtime limit.'
        }
    }
}

function Get-KilnComputeBatches {
    param([object[]]$Jobs)

    $order = [System.Collections.Generic.List[string]]::new()
    $byBatch = @{}
    foreach ($job in $Jobs) {
        if (-not $job.batchId) { continue }
        if (-not $byBatch.ContainsKey($job.batchId)) {
            $byBatch[$job.batchId] = [System.Collections.Generic.List[object]]::new()
            $order.Add($job.batchId)
        }
        $byBatch[$job.batchId].Add($job)
    }

    $batches = [System.Collections.Generic.List[object]]::new()
    foreach ($batchId in $order) {
        $items = $byBatch[$batchId]
        $chunkCount = [int]$items[0].chunkCount
        $chunks = @{}
        $start = [long]$items[0].start
        $end = [long]$items[0].end
        $createdAt = $items[0].createdAt
        $finishedAt = $null
        $workerMs = [long]0
        $crossCheck = $false
        foreach ($job in $items) {
            if ([long]$job.start -lt $start) { $start = [long]$job.start }
            if ([long]$job.end -gt $end) { $end = [long]$job.end }
            if ($job.createdAt -lt $createdAt) { $createdAt = $job.createdAt }
            if ($job.finishedAt -and (-not $finishedAt -or $job.finishedAt -gt $finishedAt)) { $finishedAt = $job.finishedAt }
            if ($null -ne $job.elapsedMs) { $workerMs += [long]$job.elapsedMs }
            if ($job.checkId) { $crossCheck = $true }
            $key = [int]$job.chunkIndex
            if (-not $chunks.ContainsKey($key)) { $chunks[$key] = @{ done = $null; active = $false; cancelled = $false } }
            if ($job.status -ceq 'completed' -and -not $chunks[$key].done) { $chunks[$key].done = $job }
            if ($job.status -cin @('queued', 'running', 'checking')) { $chunks[$key].active = $true }
            if ($job.status -ceq 'cancelled') { $chunks[$key].cancelled = $true }
        }
        $completed = 0
        $active = 0
        $cancelled = 0
        $primeCount = [long]0
        foreach ($chunk in $chunks.Values) {
            if ($chunk.done) {
                $completed++
                $primeCount += [long]$chunk.done.primeCount
            }
            elseif ($chunk.active) { $active++ }
            elseif ($chunk.cancelled) { $cancelled++ }
        }
        $status = if ($completed -eq $chunkCount) { 'completed' } elseif ($active) { 'running' } elseif ($cancelled) { 'cancelled' } else { 'failed' }
        $wallMs = $null
        if ($status -ceq 'completed' -and $finishedAt) {
            $wallMs = [long]([DateTimeOffset]::Parse($finishedAt) - [DateTimeOffset]::Parse($createdAt)).TotalMilliseconds
        }
        $batches.Add(@{
            id = $batchId
            start = $start
            end = $end
            chunkCount = $chunkCount
            completedChunks = $completed
            crossCheck = $crossCheck
            status = $status
            primeCount = $primeCount
            workerMs = $workerMs
            wallMs = $wallMs
            createdAt = $createdAt
        })
    }
    return $batches.ToArray()
}

function Get-KilnComputeOverview {
    param([DateTimeOffset]$Now, [string]$ProjectId)

    $devices = @($script:KilnCompute.Devices | Where-Object { ([string]$_.projectId) -ceq $ProjectId } |
        Sort-Object -Property pairedAt -Descending | ForEach-Object { Get-KilnComputePublicDevice $_ $Now })
    $poolJobs = @($script:KilnCompute.Jobs | Where-Object { ([string]$_.projectId) -ceq $ProjectId })
    $jobs = @($poolJobs | Sort-Object -Property createdAt -Descending | ForEach-Object { Get-KilnComputePublicJob $_ })
    $batches = @(Get-KilnComputeBatches $poolJobs)
    [array]::Reverse($batches)
    $online = @($devices | Where-Object { $_.online })
    $slots = 0
    $busySlots = 0
    foreach ($device in $online) {
        $slots += $device.slots
        $busySlots += $device.busySlots
    }
    return New-KilnComputeResponse '200 OK' @{
        projectId = if ($ProjectId) { $ProjectId } else { $null }
        devices = $devices
        jobs = $jobs
        batches = $batches
        capacity = @{
            onlineDevices = $online.Count
            slots = $slots
            busySlots = $busySlots
            queuedJobs = @($jobs | Where-Object { $_.status -ceq 'queued' }).Count
        }
        instances = @($script:KilnCompute.Instances | Where-Object { ([string]$_.projectId) -ceq $ProjectId } |
            Sort-Object -Property createdAt -Descending | ForEach-Object { Get-KilnPublicInstance $_ $Now })
        instanceCatalog = Get-KilnInstanceCatalog
        jobPresets = $script:KilnComputePresets
        rangeLimits = @{
            maxEnd = $script:KilnComputeRangeMaxEnd
            maxChunkSpan = $script:KilnComputeRangeMaxSpan
            maxChunks = $script:KilnComputeMaxChunks
            maxRuntimeSeconds = $script:KilnComputeMaxRuntimeSeconds
        }
    }
}

function New-KilnComputePairing {
    param([DateTimeOffset]$Now, [string]$ProjectId)

    $activeCodes = @($script:KilnCompute.Codes.Values | Where-Object { ([string]$_.projectId) -ceq $ProjectId })
    if ($activeCodes.Count -ge $script:KilnComputeMaxPairingCodes) {
        return New-KilnComputeResponse '429 Too Many Requests' @{ error = 'Wait for an existing pairing code to expire before creating another.' }
    }
    do {
        $raw = New-KilnComputeRandomText -Size 6 -Hex
        $digest = Get-KilnComputeDigest $raw
    } while ($script:KilnCompute.Codes.ContainsKey($digest))
    $expiration = $Now.AddMinutes(5)
    $project = if ($ProjectId) { $ProjectId } else { $null }
    $script:KilnCompute.Codes[$digest] = @{ expiresAt = $expiration; projectId = $project }
    return New-KilnComputeResponse '201 Created' @{
        code = $raw.Substring(0, 4) + '-' + $raw.Substring(4, 4) + '-' + $raw.Substring(8, 4)
        expiresAt = $expiration.ToString('o')
        projectId = $project
    }
}

function Add-KilnComputeDevice {
    param($Body, [DateTimeOffset]$Now)

    if ($Body.code -isnot [string] -or $Body.code.Length -gt 30) {
        return New-KilnComputeResponse '400 Bad Request' @{ error = 'Enter the pairing code shown in the console.' }
    }
    $raw = ($Body.code -replace '[\s-]', '').ToUpperInvariant()
    if ($raw -cnotmatch '^[0-9A-F]{12}$') {
        return New-KilnComputeResponse '400 Bad Request' @{ error = 'Enter the pairing code shown in the console.' }
    }
    $digest = Get-KilnComputeDigest $raw
    if (-not $script:KilnCompute.Codes.ContainsKey($digest)) {
        return New-KilnComputeResponse '400 Bad Request' @{ error = 'This pairing code is invalid, expired, or already used.' }
    }
    $pairing = $script:KilnCompute.Codes[$digest]
    if (-not (Test-KilnComputeLabel $Body.name 1 60) -or
        $Body.kind -cnotin @('mobile', 'desktop', 'laptop', 'browser', 'native') -or
        ($null -ne $Body.platform -and -not (Test-KilnComputeLabel $Body.platform 0 60)) -or
        -not (Test-KilnComputeNumber $Body.logicalCores 1 256 -Whole) -or
        -not (Test-KilnComputeNumber $Body.slots 1 4 -Whole) -or $Body.slots -gt $Body.logicalCores -or
        ($null -ne $Body.memoryGiB -and -not (Test-KilnComputeNumber $Body.memoryGiB 0.25 4096))) {
        return New-KilnComputeResponse '400 Bad Request' @{
            error = 'Use a device name of 1 to 60 characters and choose 1 to 4 slots within the reported CPU capacity.'
        }
    }
    $poolDevices = @($script:KilnCompute.Devices | Where-Object { $_.projectId -ceq $pairing.projectId })
    if ($poolDevices.Count -ge $script:KilnComputeMaxDevices -or $script:KilnCompute.Devices.Count -ge $script:KilnComputeMaxStoredDevices) {
        return New-KilnComputeResponse '409 Conflict' @{ error = 'The device registry is full. Remove an unused device before pairing another.' }
    }
    if ($null -ne $Body.instanceHost -and $Body.kind -cnotin @('desktop', 'laptop', 'native')) {
        return New-KilnComputeResponse '400 Bad Request' @{ error = 'Only desktop agents can host instances.' }
    }
    $token = New-KilnComputeRandomText -Size 32
    $device = [pscustomobject]@{
        id = New-KilnComputeId 'dev'
        projectId = $pairing.projectId
        name = $Body.name.Trim()
        kind = [string]$Body.kind
        platform = ([string]$Body.platform).Trim()
        logicalCores = [int]$Body.logicalCores
        memoryGiB = if ($null -ne $Body.memoryGiB) { [Math]::Round([double]$Body.memoryGiB, 2) } else { $null }
        slots = [int]$Body.slots
        connected = $true
        tokenDigest = Get-KilnComputeDigest $token
        pairedAt = $Now.ToString('o')
        lastSeenAt = $Now.ToString('o')
        rejectedResults = 0
        instanceHost = $null
    }
    if (-not (Set-KilnInstanceHost $device $Body.instanceHost)) {
        return New-KilnComputeResponse '400 Bad Request' @{ error = 'Report hosting capacity as whole vCPUs and MiB of memory.' }
    }
    Set-KilnComputeChanged
    $script:KilnCompute.Devices.Add($device)
    $script:KilnCompute.Codes.Remove($digest)
    return New-KilnComputeResponse '201 Created' @{
        deviceId = $device.id
        projectId = $device.projectId
        token = $token
        heartbeatSeconds = $script:KilnComputeHeartbeatSeconds
    }
}

function New-KilnComputeJobRecord {
    param([hashtable]$Fields, [DateTimeOffset]$Now, [string]$ProjectId)

    $job = [ordered]@{
        id = New-KilnComputeId 'job'
        projectId = if ($ProjectId) { $ProjectId } else { $null }
        kind = 'prime-count'
        presetId = $null
        label = $null
        limit = $null
        start = $null
        end = $null
        batchId = $null
        chunkIndex = $null
        chunkCount = $null
        checkId = $null
        replica = $null
        verification = 'known-answer'
        status = 'queued'
        targetDeviceId = $null
        deviceId = $null
        deviceName = $null
        createdAt = $Now.ToString('o')
        startedAt = $null
        finishedAt = $null
        primeCount = $null
        elapsedMs = $null
        error = $null
        attempts = 0
        leaseId = $null
        leaseExpiresAt = $null
    }
    foreach ($name in $Fields.Keys) { $job[$name] = $Fields[$name] }
    return [pscustomobject]$job
}

# Makes room for new jobs by dropping the oldest finished jobs in the pool. Returns $false when the pool is full.
function Optimize-KilnComputeStorage {
    param([int]$Needed, [string]$ProjectId)

    $poolJobs = @($script:KilnCompute.Jobs | Where-Object { ([string]$_.projectId) -ceq $ProjectId })
    $active = @($poolJobs | Where-Object { $_.status -cin @('queued', 'running', 'checking') }).Count
    if ($active + $Needed -gt $script:KilnComputeMaxActiveJobs) { return 'active' }
    $excess = [Math]::Max($poolJobs.Count + $Needed - $script:KilnComputeMaxJobs,
        $script:KilnCompute.Jobs.Count + $Needed - $script:KilnComputeMaxStoredJobs)
    if ($excess -le 0) { return 'ok' }
    $finished = @($poolJobs | Where-Object { $_.status -cin @('completed', 'failed', 'cancelled') } | Select-Object -First $excess)
    if ($finished.Count -lt $excess) { return 'storage' }
    Set-KilnComputeChanged
    foreach ($job in $finished) { [void]$script:KilnCompute.Jobs.Remove($job) }
    return 'ok'
}

function Add-KilnComputeRangeBatch {
    param($Body, [DateTimeOffset]$Now, [string]$ProjectId)

    if (-not (Test-KilnComputeRange $Body.start $Body.end)) {
        return New-KilnComputeResponse '400 Bad Request' @{ error = 'Enter a range from 0 to 1,000,000,000,000 where the end is at least the start.' }
    }
    $chunks = if ($null -eq $Body.chunks) { 1 } else { $Body.chunks }
    if (-not (Test-KilnComputeNumber $chunks 1 $script:KilnComputeMaxChunks -Whole)) {
        return New-KilnComputeResponse '400 Bad Request' @{ error = "Split the range into 1 to $($script:KilnComputeMaxChunks) chunks." }
    }
    if ($null -ne $Body.crossCheck -and $Body.crossCheck -isnot [bool]) {
        return New-KilnComputeResponse '400 Bad Request' @{ error = 'Cross-check must be true or false.' }
    }
    $crossCheck = $Body.crossCheck -ne $false
    if ($crossCheck -and $Body.deviceId) {
        return New-KilnComputeResponse '400 Bad Request' @{ error = 'Cross-checked jobs run on two different devices. Leave the target automatic or turn off cross-checking.' }
    }
    $start = [long]$Body.start
    $end = [long]$Body.end
    $chunks = [int]$chunks
    $total = $end - $start + 1
    if ($chunks -gt $total) {
        return New-KilnComputeResponse '400 Bad Request' @{ error = 'Use no more chunks than numbers in the range.' }
    }
    $base = [long][Math]::Floor($total / $chunks)
    $remainder = $total - ($base * $chunks)
    if ($base + [Math]::Min(1, $remainder) -gt $script:KilnComputeRangeMaxSpan) {
        return New-KilnComputeResponse '400 Bad Request' @{ error = 'Each chunk can cover at most 1,000,000,000 numbers. Split the range into more chunks.' }
    }
    $copies = if ($crossCheck) { 2 } else { 1 }
    $room = Optimize-KilnComputeStorage ($chunks * $copies) $ProjectId
    if ($room -ceq 'active') {
        return New-KilnComputeResponse '409 Conflict' @{ error = 'The compute queue cannot hold this batch. Wait for jobs to finish, cancel waiting jobs, or use fewer chunks.' }
    }
    if ($room -ceq 'storage') {
        return New-KilnComputeResponse '409 Conflict' @{ error = 'Job storage is full. Wait for jobs to finish or cancel waiting jobs.' }
    }

    $batchId = New-KilnComputeId 'batch'
    $spans = [System.Collections.Generic.List[object]]::new()
    $next = $start
    for ($index = 0; $index -lt $chunks; $index++) {
        $size = $base + $(if ($index -lt $remainder) { 1 } else { 0 })
        $spans.Add(@{ start = $next; end = $next + $size - 1; checkId = if ($crossCheck) { New-KilnComputeId 'chk' } else { $null } })
        $next += $size
    }
    Set-KilnComputeChanged
    $created = [System.Collections.Generic.List[object]]::new()
    # All first copies queue before any second copy, so one device can start every chunk while a second device catches up.
    for ($replica = 1; $replica -le $copies; $replica++) {
        for ($index = 0; $index -lt $chunks; $index++) {
            $span = $spans[$index]
            $job = New-KilnComputeJobRecord @{
                kind = 'prime-range'
                presetId = $script:KilnComputeRangeWorkload
                label = 'Prime range'
                start = $span.start
                end = $span.end
                batchId = $batchId
                chunkIndex = $index + 1
                chunkCount = $chunks
                checkId = $span.checkId
                replica = if ($crossCheck) { $replica } else { $null }
                verification = if ($crossCheck) { 'cross-check' } else { 'unverified' }
                targetDeviceId = if ($Body.deviceId) { $Body.deviceId } else { $null }
            } $Now $ProjectId
            $script:KilnCompute.Jobs.Add($job)
            $created.Add($job)
        }
    }
    $batch = Get-KilnComputeBatches $created.ToArray() | Select-Object -First 1
    return New-KilnComputeResponse '201 Created' @{
        batch = $batch
        jobs = @($created | ForEach-Object { Get-KilnComputePublicJob $_ })
    }
}

function Add-KilnComputeJob {
    param($Body, [DateTimeOffset]$Now, [string]$ProjectId)

    if ($Body.presetId -isnot [string]) {
        return New-KilnComputeResponse '400 Bad Request' @{ error = 'Choose an available compute workload.' }
    }
    if ($null -ne $Body.deviceId -and ($Body.deviceId -isnot [string] -or $Body.deviceId.Length -gt 20)) {
        return New-KilnComputeResponse '400 Bad Request' @{ error = 'Choose a registered device or leave device allocation automatic.' }
    }
    if ($Body.deviceId -and -not (Get-KilnComputeDevice $Body.deviceId $ProjectId)) {
        return New-KilnComputeResponse '404 Not Found' @{ error = 'The selected device is no longer registered.' }
    }
    if ($Body.presetId -ceq $script:KilnComputeRangeWorkload) {
        return Add-KilnComputeRangeBatch $Body $Now $ProjectId
    }
    $preset = $script:KilnComputePresets | Where-Object { $_.id -ceq $Body.presetId } | Select-Object -First 1
    if (-not $preset) {
        return New-KilnComputeResponse '400 Bad Request' @{ error = 'Choose an available compute workload.' }
    }
    $room = Optimize-KilnComputeStorage 1 $ProjectId
    if ($room -ceq 'active') {
        return New-KilnComputeResponse '409 Conflict' @{ error = 'The compute queue is full. Wait for jobs to finish or cancel waiting jobs.' }
    }
    if ($room -ceq 'storage') {
        return New-KilnComputeResponse '409 Conflict' @{ error = 'Job storage is full. Wait for jobs to finish or cancel waiting jobs.' }
    }
    $job = New-KilnComputeJobRecord @{
        presetId = $preset.id
        label = $preset.label
        limit = $preset.limit
        targetDeviceId = if ($Body.deviceId) { $Body.deviceId } else { $null }
    } $Now $ProjectId
    Set-KilnComputeChanged
    $script:KilnCompute.Jobs.Add($job)
    return New-KilnComputeResponse '201 Created' @{ job = Get-KilnComputePublicJob $job }
}

function Set-KilnComputeJobCancelled {
    param($Job, [DateTimeOffset]$Now, [string]$Message)

    $Job.status = 'cancelled'
    $Job.finishedAt = $Now.ToString('o')
    $Job.leaseId = $null
    $Job.leaseExpiresAt = $null
    $Job.error = $Message
}

# Settles a cross-checked chunk: two matching results complete it, results that disagree fail and count
# against their device, and a chunk without agreement gets another copy until the replica limit.
function Update-KilnComputeCheck {
    param([string]$CheckId, $ProjectId, [DateTimeOffset]$Now)

    $group = [System.Collections.Generic.List[object]]::new()
    foreach ($job in $script:KilnCompute.Jobs) {
        if ($job.checkId -ceq $CheckId -and ([string]$job.projectId) -ceq ([string]$ProjectId)) { $group.Add($job) }
    }
    if ($group.Count -eq 0) { return }
    foreach ($job in $group) {
        if ($job.status -cin @('completed', 'cancelled')) { return }
    }

    $votes = @{}
    foreach ($job in $group) {
        if ($job.status -cne 'checking') { continue }
        $key = [string]$job.primeCount
        $votes[$key] = 1 + $(if ($votes.ContainsKey($key)) { $votes[$key] } else { 0 })
    }
    $agreed = $votes.Keys | Where-Object { $votes[$_] -ge 2 } | Select-Object -First 1
    if ($null -ne $agreed) {
        foreach ($job in $group) {
            if ($job.status -ceq 'checking') {
                if ([string]$job.primeCount -ceq $agreed) {
                    $job.status = 'completed'
                    $job.error = $null
                }
                else {
                    $job.status = 'failed'
                    $job.error = 'Another two devices agreed on a different count, so this result was rejected.'
                    $device = Get-KilnComputeDevice $job.deviceId ([string]$job.projectId)
                    if ($device) { $device.rejectedResults = [int]$device.rejectedResults + 1 }
                }
            }
            elseif ($job.status -cin @('queued', 'running')) {
                Set-KilnComputeJobCancelled $job $Now 'Not needed after two devices agreed on the result.'
            }
        }
        return
    }

    foreach ($job in $group) {
        if ($job.status -cin @('queued', 'running')) { return }
    }
    if ($group.Count -lt $script:KilnComputeMaxReplicas) {
        $template = $group[0]
        $replica = 0
        foreach ($job in $group) { if ([int]$job.replica -gt $replica) { $replica = [int]$job.replica } }
        $script:KilnCompute.Jobs.Add((New-KilnComputeJobRecord @{
            kind = $template.kind
            presetId = $template.presetId
            label = $template.label
            start = $template.start
            end = $template.end
            batchId = $template.batchId
            chunkIndex = $template.chunkIndex
            chunkCount = $template.chunkCount
            checkId = $template.checkId
            replica = $replica + 1
            verification = 'cross-check'
        } $Now ([string]$template.projectId)))
        return
    }
    foreach ($job in $group) {
        if ($job.status -ceq 'checking') {
            $job.status = 'failed'
            $job.error = "No two of $($script:KilnComputeMaxReplicas) devices returned the same count."
        }
    }
}

function Stop-KilnComputeJob {
    param($Body, [DateTimeOffset]$Now, [string]$ProjectId)

    $byBatch = $Body.batchId -is [string]
    if ($byBatch -eq ($Body.jobId -is [string])) {
        return New-KilnComputeResponse '400 Bad Request' @{ error = 'Choose one job or one batch to cancel.' }
    }
    $active = @('queued', 'running', 'checking')
    if ($byBatch) {
        $items = @($script:KilnCompute.Jobs | Where-Object { $_.batchId -ceq $Body.batchId -and ([string]$_.projectId) -ceq $ProjectId })
        if (-not $items) {
            return New-KilnComputeResponse '404 Not Found' @{ error = 'The compute batch was not found.' }
        }
        $open = @($items | Where-Object { $_.status -cin $active })
        if (-not $open) {
            return New-KilnComputeResponse '409 Conflict' @{ error = 'This compute batch has already finished.' }
        }
        Set-KilnComputeChanged
        foreach ($job in $open) { Set-KilnComputeJobCancelled $job $Now 'Batch cancelled from the console.' }
        return New-KilnComputeResponse '200 OK' @{ batchId = $Body.batchId; cancelledJobs = $open.Count }
    }

    $job = Get-KilnComputeJob $Body.jobId $ProjectId
    if (-not $job) {
        return New-KilnComputeResponse '404 Not Found' @{ error = 'The compute job was not found.' }
    }
    if ($job.status -cin $active) {
        Set-KilnComputeChanged
        # One copy of a cross-checked chunk cannot be verified alone, so its other copies stop too.
        $related = if ($job.checkId) {
            @($script:KilnCompute.Jobs | Where-Object { $_.checkId -ceq $job.checkId -and $_.projectId -ceq $job.projectId -and $_.status -cin $active })
        }
        else { @($job) }
        foreach ($item in $related) { Set-KilnComputeJobCancelled $item $Now 'Cancelled from the console.' }
    }
    elseif ($job.status -cne 'cancelled') {
        return New-KilnComputeResponse '409 Conflict' @{ error = 'This compute job has already finished.' }
    }
    return New-KilnComputeResponse '200 OK' @{ job = Get-KilnComputePublicJob $job }
}

function Remove-KilnComputeDevice {
    param($Body, [DateTimeOffset]$Now, [string]$ProjectId)

    $device = Get-KilnComputeDevice $Body.deviceId $ProjectId
    if (-not $device) {
        return New-KilnComputeResponse '404 Not Found' @{ error = 'The compute device was not found.' }
    }
    Set-KilnComputeChanged
    foreach ($job in @($script:KilnCompute.Jobs)) {
        if ($job.projectId -cne $device.projectId) { continue }
        if ($job.status -cin @('queued', 'running') -and $job.targetDeviceId -ceq $device.id) {
            Set-KilnComputeJobCancelled $job $Now 'The selected device was removed from the compute pool.'
        }
        elseif ($job.status -ceq 'running' -and $job.deviceId -ceq $device.id) {
            Reset-KilnComputeLease $job $Now 'The device was removed before returning a result.'
        }
    }
    foreach ($instance in $script:KilnCompute.Instances) {
        if ($instance.deviceId -ceq $device.id -and $instance.status -cne 'terminated') {
            Set-KilnInstanceTerminated $instance $Now 'The host device was removed. Its agent deletes the container when it next connects.'
        }
    }
    [void]$script:KilnCompute.Devices.Remove($device)
    return New-KilnComputeResponse '200 OK' @{ deviceId = $device.id; projectId = $device.projectId; revoked = $true }
}

function Get-KilnComputeClaim {
    param($Device, $Body, [DateTimeOffset]$Now)

    if ($null -ne $Body.heartbeatOnly -and $Body.heartbeatOnly -isnot [bool]) {
        return New-KilnComputeResponse '400 Bad Request' @{ error = 'Heartbeat-only mode must be true or false.' }
    }
    if ($null -ne $Body.instanceHost -and $Device.kind -cnotin @('desktop', 'laptop', 'native')) {
        return New-KilnComputeResponse '400 Bad Request' @{ error = 'Only desktop agents can host instances.' }
    }
    if (-not (Set-KilnInstanceHost $Device $Body.instanceHost)) {
        return New-KilnComputeResponse '400 Bad Request' @{ error = 'Report hosting capacity as whole vCPUs and MiB of memory.' }
    }
    # Each heartbeat renews the leases of jobs this device is still running. The renewal is not saved:
    # a coordinator restart requeues running jobs anyway.
    $renewedUntil = $Now.AddSeconds($script:KilnComputeLeaseSeconds).ToString('o')
    $leaseIds = [System.Collections.Generic.List[string]]::new()
    $busy = 0
    $ownChecks = @{}
    foreach ($job in $script:KilnCompute.Jobs) {
        if ($job.deviceId -cne $Device.id -or $job.projectId -cne $Device.projectId) { continue }
        if ($job.checkId) { $ownChecks[$job.checkId] = $true }
        if ($job.status -ceq 'running') {
            $job.leaseExpiresAt = $renewedUntil
            $leaseIds.Add($job.leaseId)
            $busy++
        }
    }

    $work = $null
    if (-not $Body.heartbeatOnly -and $busy -lt $Device.slots) {
        $job = $null
        foreach ($candidate in $script:KilnCompute.Jobs) {
            if ($candidate.status -ceq 'queued' -and $candidate.projectId -ceq $Device.projectId -and
                (-not $candidate.targetDeviceId -or $candidate.targetDeviceId -ceq $Device.id) -and
                # A device never checks its own work: each copy of a chunk goes to a different device.
                (-not $candidate.checkId -or -not $ownChecks.ContainsKey($candidate.checkId))) {
                $job = $candidate
                break
            }
        }
        if ($job) {
            Set-KilnComputeChanged
            $job.status = 'running'
            $job.deviceId = $Device.id
            $job.deviceName = $Device.name
            $job.startedAt = $Now.ToString('o')
            $job.attempts += 1
            $job.leaseId = New-KilnComputeRandomText -Size 18
            $job.leaseExpiresAt = $renewedUntil
            $leaseIds.Add($job.leaseId)
            $work = @{ id = $job.id; leaseId = $job.leaseId; kind = $job.kind; leaseExpiresAt = $job.leaseExpiresAt }
            if ($job.kind -ceq 'prime-range') {
                $work.start = $job.start
                $work.end = $job.end
            }
            else {
                $work.limit = $job.limit
            }
        }
    }
    $Device.connected = $true
    $Device.lastSeenAt = $Now.ToString('o')
    $reply = @{
        job = $work
        projectId = $Device.projectId
        activeLeaseIds = $leaseIds.ToArray()
        heartbeatSeconds = $script:KilnComputeHeartbeatSeconds
    }
    if ($Device.PSObject.Properties['instanceHost'] -and $null -ne $Device.instanceHost) {
        $assignments = Get-KilnInstanceAssignments $Device $Now
        $reply.deviceId = $Device.id
        $reply.instances = $assignments.instances
        $reply.commands = $assignments.commands
    }
    return New-KilnComputeResponse '200 OK' $reply
}

function Set-KilnComputeResult {
    param($Device, $Body, [DateTimeOffset]$Now)

    if ($Body.jobId -isnot [string] -or $Body.jobId -cnotmatch '^job-[0-9a-f]{16}$' -or
        $Body.leaseId -isnot [string] -or $Body.leaseId -cnotmatch '^[A-Za-z0-9_-]{24}$') {
        return New-KilnComputeResponse '400 Bad Request' @{ error = 'Provide the job and lease identifiers returned by the coordinator.' }
    }
    $job = Get-KilnComputeJob $Body.jobId ([string]$Device.projectId)
    if (-not $job -or $job.deviceId -cne $Device.id -or $job.leaseId -cne $Body.leaseId) {
        return New-KilnComputeResponse '409 Conflict' @{ error = 'This compute lease is no longer active.' }
    }
    if ($job.status -cin @('checking', 'completed', 'failed')) {
        return New-KilnComputeResponse '200 OK' @{ job = Get-KilnComputePublicJob $job }
    }
    $maximum = if ($job.kind -ceq 'prime-range') { [long]$job.end - [long]$job.start + 1 } else { $job.limit }
    if (-not (Test-KilnComputeNumber $Body.primeCount 0 $maximum -Whole) -or
        -not (Test-KilnComputeNumber $Body.elapsedMs 0 ($script:KilnComputeMaxRuntimeSeconds * 1000) -Whole)) {
        return New-KilnComputeResponse '400 Bad Request' @{ error = 'Provide a whole-number prime count and elapsed time in milliseconds.' }
    }
    Set-KilnComputeChanged
    $job.primeCount = [long]$Body.primeCount
    $job.elapsedMs = [int]$Body.elapsedMs
    $job.finishedAt = $Now.ToString('o')
    $job.leaseExpiresAt = $null
    $Device.connected = $true
    $Device.lastSeenAt = $Now.ToString('o')
    if ($job.kind -ceq 'prime-range') {
        if ($job.checkId) {
            $job.status = 'checking'
            Update-KilnComputeCheck $job.checkId $job.projectId $Now
        }
        else {
            $job.status = 'completed'
        }
        return New-KilnComputeResponse '200 OK' @{ job = Get-KilnComputePublicJob $job }
    }
    $preset = $script:KilnComputePresets | Where-Object { $_.id -ceq $job.presetId } | Select-Object -First 1
    if ($job.primeCount -eq $preset.expectedResult) {
        $job.status = 'completed'
    }
    else {
        $job.status = 'failed'
        $job.error = 'The reported prime count did not match the known result.'
        $Device.rejectedResults = [int]$Device.rejectedResults + 1
    }
    return New-KilnComputeResponse '200 OK' @{ job = Get-KilnComputePublicJob $job }
}

function Disconnect-KilnComputeWorker {
    param($Device, [DateTimeOffset]$Now)

    foreach ($job in @($script:KilnCompute.Jobs)) {
        if ($job.status -ceq 'running' -and $job.deviceId -ceq $Device.id -and $job.projectId -ceq $Device.projectId) {
            Set-KilnComputeChanged
            Reset-KilnComputeLease $job $Now 'The device disconnected before returning a result.'
        }
    }
    $Device.connected = $false
    $Device.lastSeenAt = $Now.ToString('o')
    return New-KilnComputeResponse '200 OK' @{ deviceId = $Device.id; projectId = $Device.projectId; connected = $false }
}

function Invoke-ComputeCoordinator {
    param(
        [string]$Method,
        [string]$Path,
        $Body,
        [string]$Token,
        [switch]$WorkerOnly,
        [string]$ProjectId = ''
    )

    $workerPaths = @('/api/compute/pair', '/api/compute/worker/claim', '/api/compute/worker/result', '/api/compute/worker/disconnect',
        '/api/compute/worker/instances', '/api/compute/worker/command-result')
    $adminPaths = @('/api/compute/overview', '/api/compute/pairing', '/api/compute/jobs', '/api/compute/jobs/cancel', '/api/compute/devices/revoke',
        '/api/compute/instances', '/api/compute/instances/action', '/api/compute/instances/command', '/api/compute/instances/command/result')
    $relayPaths = @('/api/compute/relay/authorize')
    if ($Path -cnotin ($workerPaths + $adminPaths + $relayPaths) -or ($WorkerOnly -and $Path -cnotin $workerPaths) -or
        ($ProjectId -and $Path -cnotin $adminPaths)) {
        return New-KilnComputeResponse '404 Not Found' @{ error = 'This compute route was not found.' }
    }
    if ($ProjectId -and -not (Test-KilnComputeProjectId $ProjectId)) {
        return New-KilnComputeResponse '400 Bad Request' @{ error = 'This compute project is invalid.' }
    }
    $allowed = if ($Path -ceq '/api/compute/overview') { 'GET' } else { 'POST' }
    if ($Method -cne $allowed) {
        return @{ status = '405 Method Not Allowed'; allow = $allowed; data = @{ error = 'This compute route uses a different method.' } }
    }
    if ($Method -ceq 'POST' -and $null -ne $Body -and $Body -isnot [pscustomobject] -and $Body -isnot [hashtable]) {
        return New-KilnComputeResponse '400 Bad Request' @{ error = 'Send a JSON object to this compute route.' }
    }
    if (-not $script:KilnCompute) {
        return New-KilnComputeResponse '503 Service Unavailable' @{ error = 'The compute coordinator is unavailable.' }
    }
    $device = $null
    if ($Path.StartsWith('/api/compute/worker/', [StringComparison]::Ordinal)) {
        $device = Get-KilnComputeWorker $Token
        if (-not $device) {
            return New-KilnComputeResponse '401 Unauthorized' @{ error = 'Pair this device in the console to continue.' }
        }
    }
    try {
        $now = [DateTimeOffset]::UtcNow
        Clear-KilnComputeExpired $now
        $response = switch -CaseSensitive ($Path) {
            '/api/compute/overview' { Get-KilnComputeOverview $now $ProjectId }
            '/api/compute/pairing' { New-KilnComputePairing $now $ProjectId }
            '/api/compute/pair' { Add-KilnComputeDevice $Body $now }
            '/api/compute/jobs' { Add-KilnComputeJob $Body $now $ProjectId }
            '/api/compute/jobs/cancel' { Stop-KilnComputeJob $Body $now $ProjectId }
            '/api/compute/devices/revoke' { Remove-KilnComputeDevice $Body $now $ProjectId }
            '/api/compute/worker/claim' { Get-KilnComputeClaim $device $Body $now }
            '/api/compute/worker/result' { Set-KilnComputeResult $device $Body $now }
            '/api/compute/worker/disconnect' { Disconnect-KilnComputeWorker $device $now }
            '/api/compute/worker/instances' { Set-KilnInstanceReport $device $Body $now }
            '/api/compute/worker/command-result' { Set-KilnInstanceCommandResult $device $Body $now }
            '/api/compute/instances' { Add-KilnInstance $Body $now $ProjectId }
            '/api/compute/instances/action' { Set-KilnInstanceAction $Body $now $ProjectId }
            '/api/compute/instances/command' { Add-KilnInstanceCommand $Body $now $ProjectId }
            '/api/compute/instances/command/result' { Get-KilnInstanceCommandResult $Body $ProjectId }
            '/api/compute/relay/authorize' { Get-KilnRelayAuthorization $Body }
        }
        if ($null -ne $script:KilnCompute.Checkpoint) { Save-KilnComputeDocument }
        return $response
    }
    catch {
        if ($null -ne $script:KilnCompute.Checkpoint) {
            Set-KilnComputeDocument (ConvertFrom-Json -InputObject $script:KilnCompute.Checkpoint.json)
            $script:KilnCompute.Codes = $script:KilnCompute.Checkpoint.codes
        }
        Write-Verbose 'The compute coordinator could not apply a request.'
        return New-KilnComputeResponse '500 Internal Server Error' @{ error = 'The compute coordinator could not apply this request.' }
    }
    finally {
        $script:KilnCompute.Checkpoint = $null
    }
}

. (Join-Path $PSScriptRoot 'compute-instances.ps1')
