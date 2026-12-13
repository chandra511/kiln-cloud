# Server instances on connected devices. Each instance is a Docker container that a paired device agent runs
# with resource limits. The coordinator keeps the desired state; agents report what is actually running.
# Dot-sourced after compute-coordinator.ps1 and shares $script:KilnCompute.

$script:KilnInstancePlans = @(
    @{ id = 'sprout'; label = 'Sprout'; vcpus = 1; memoryMiB = 1024 }
    @{ id = 'grove'; label = 'Grove'; vcpus = 2; memoryMiB = 4096 }
    @{ id = 'canopy'; label = 'Canopy'; vcpus = 4; memoryMiB = 8192 }
)
# Only these images can be launched. Server images keep their own start command; OS images stay up with sleep.
$script:KilnInstanceImages = @(
    @{ id = 'ubuntu:24.04'; label = 'Ubuntu 24.04 LTS'; port = $null; command = @('sleep', 'infinity') }
    @{ id = 'debian:12'; label = 'Debian 12'; port = $null; command = @('sleep', 'infinity') }
    @{ id = 'nginx:alpine'; label = 'nginx web server'; port = 80; command = $null }
    @{ id = 'httpd:alpine'; label = 'Apache httpd'; port = 80; command = $null }
    @{ id = 'node:22-alpine'; label = 'Node.js 22'; port = 3000; command = @('sleep', 'infinity') }
    @{ id = 'python:3.13-slim'; label = 'Python 3.13 (file server on 8000)'; port = 8000; command = @('python', '-m', 'http.server', '8000') }
    @{ id = 'redis:7-alpine'; label = 'Redis 7'; port = 6379; command = $null }
)
$script:KilnInstanceMaxPerPool = 32
$script:KilnInstanceMaxStored = 200
$script:KilnInstanceUnreachableSeconds = 120
$script:KilnInstanceMaxUserData = 16384
$script:KilnInstanceMaxCommand = 2000
$script:KilnInstanceMaxOutput = 65536
$script:KilnInstanceMaxPendingCommands = 4
$script:KilnInstanceMaxStoredCommands = 200
$script:KilnInstanceCommandSeconds = 60
$script:KilnInstanceUserDataSeconds = 600
$script:KilnInstanceStatuses = @('pending', 'running', 'stopping', 'stopped', 'shutting-down', 'terminated', 'failed')
# Set by serve.ps1. The relay proves itself with this secret before it learns which instances a device token serves.
$script:KilnRelaySecret = ''

function Test-KilnInstanceId {
    param($Value, [string]$Prefix = 'i')

    return ($Value -is [string] -and $Value -cmatch ('^' + $Prefix + '-[0-9a-f]{16}$'))
}

function Get-KilnInstancePlan {
    param([string]$Id)

    return $script:KilnInstancePlans | Where-Object { $_.id -ceq $Id } | Select-Object -First 1
}

function Get-KilnInstanceImage {
    param([string]$Id)

    return $script:KilnInstanceImages | Where-Object { $_.id -ceq $Id } | Select-Object -First 1
}

function Test-KilnInstanceText {
    param($Value, [int]$Maximum)

    return ($Value -is [string] -and $Value.Length -le $Maximum -and $Value -notmatch '\x00')
}

function Get-KilnInstanceUsage {
    param($Device)

    $vcpus = 0
    $memory = 0
    foreach ($instance in $script:KilnCompute.Instances) {
        if ($instance.deviceId -ceq $Device.id -and $instance.status -cne 'terminated') {
            $vcpus += [int]$instance.vcpus
            $memory += [int]$instance.memoryMiB
        }
    }
    return @{ vcpus = $vcpus; memoryMiB = $memory }
}

function Get-KilnInstanceHostView {
    param($Device)

    if (-not $Device.PSObject.Properties['instanceHost'] -or $null -eq $Device.instanceHost) { return $null }
    $usage = Get-KilnInstanceUsage $Device
    return @{
        maxVcpus = [int]$Device.instanceHost.maxVcpus
        maxMemoryMiB = [int]$Device.instanceHost.maxMemoryMiB
        usedVcpus = $usage.vcpus
        usedMemoryMiB = $usage.memoryMiB
        runtime = $Device.instanceHost.runtime
    }
}

function Get-KilnInstanceDisplayStatus {
    param($Instance, [DateTimeOffset]$Now)

    if ($Instance.status -cin @('terminated', 'failed', 'stopped')) { return $Instance.status }
    $device = $script:KilnCompute.Devices | Where-Object { $_.id -ceq $Instance.deviceId } | Select-Object -First 1
    if (-not $device -or -not $device.connected -or -not $device.lastSeenAt -or
        ([DateTimeOffset]::Parse($device.lastSeenAt)).AddSeconds($script:KilnInstanceUnreachableSeconds) -le $Now) {
        return 'unreachable'
    }
    return $Instance.status
}

function Get-KilnPublicInstance {
    param($Instance, [DateTimeOffset]$Now)

    return @{
        id = $Instance.id
        projectId = $Instance.projectId
        name = $Instance.name
        image = $Instance.image
        plan = $Instance.plan
        vcpus = $Instance.vcpus
        memoryMiB = $Instance.memoryMiB
        port = $Instance.port
        deviceId = $Instance.deviceId
        deviceName = $Instance.deviceName
        desired = $Instance.desired
        status = Get-KilnInstanceDisplayStatus $Instance $Now
        hasUserData = [bool]$Instance.userData
        error = $Instance.error
        cpuPercent = $Instance.cpuPercent
        memoryUsedMiB = $Instance.memoryUsedMiB
        createdAt = $Instance.createdAt
        launchedAt = $Instance.launchedAt
        terminatedAt = $Instance.terminatedAt
    }
}

function Get-KilnPublicCommand {
    param($Command)

    return @{
        id = $Command.id
        instanceId = $Command.instanceId
        type = $Command.type
        command = $Command.command
        status = $Command.status
        exitCode = $Command.exitCode
        output = $Command.output
        truncated = $Command.truncated
        error = $Command.error
        createdAt = $Command.createdAt
        finishedAt = $Command.finishedAt
    }
}

function Get-KilnInstanceCatalog {
    return @{
        plans = $script:KilnInstancePlans
        images = @($script:KilnInstanceImages | ForEach-Object { @{ id = $_.id; label = $_.label; port = $_.port } })
        maxUserData = $script:KilnInstanceMaxUserData
        maxCommand = $script:KilnInstanceMaxCommand
    }
}

function Get-KilnInstance {
    param([string]$Id, [string]$ProjectId)

    return $script:KilnCompute.Instances | Where-Object {
        $_.id -ceq $Id -and ([string]$_.projectId) -ceq $ProjectId
    } | Select-Object -First 1
}

function Add-KilnInstanceCommandRecord {
    param($Instance, [string]$Type, [string]$Text, [DateTimeOffset]$Now)

    $commands = $script:KilnCompute.Commands
    if ($commands.Count -ge $script:KilnInstanceMaxStoredCommands) {
        $finished = @($commands | Where-Object { $_.status -cin @('completed', 'failed', 'timed-out') } | Select-Object -First ($commands.Count - $script:KilnInstanceMaxStoredCommands + 1))
        foreach ($old in $finished) { [void]$commands.Remove($old) }
        if ($commands.Count -ge $script:KilnInstanceMaxStoredCommands) { return $null }
    }
    $command = [pscustomobject]@{
        id = New-KilnComputeId 'cmd'
        instanceId = $Instance.id
        projectId = $Instance.projectId
        deviceId = $Instance.deviceId
        type = $Type
        command = $Text
        status = 'queued'
        exitCode = $null
        output = $null
        truncated = $false
        error = $null
        createdAt = $Now.ToString('o')
        sentAt = $null
        finishedAt = $null
    }
    $commands.Add($command)
    return $command
}

function Add-KilnInstance {
    param($Body, [DateTimeOffset]$Now, [string]$ProjectId)

    $project = if ($ProjectId) { $ProjectId } else { $null }
    if ($Body.name -isnot [string] -or $Body.name -cnotmatch '^[a-z0-9][a-z0-9-]{0,39}$') {
        return New-KilnComputeResponse '400 Bad Request' @{ error = 'Name the instance with 1 to 40 lowercase letters, numbers, or hyphens.' }
    }
    $image = if ($Body.image -is [string]) { Get-KilnInstanceImage $Body.image }
    if (-not $image) {
        return New-KilnComputeResponse '400 Bad Request' @{ error = 'Choose one of the listed images.' }
    }
    $plan = if ($Body.plan -is [string]) { Get-KilnInstancePlan $Body.plan }
    if (-not $plan) {
        return New-KilnComputeResponse '400 Bad Request' @{ error = 'Choose the Sprout, Grove, or Canopy plan.' }
    }
    $port = $image.port
    if ($null -ne $Body.port) {
        if (-not (Test-KilnComputeNumber $Body.port 1 65535 -Whole)) {
            return New-KilnComputeResponse '400 Bad Request' @{ error = 'Use a container port from 1 to 65535.' }
        }
        $port = [int]$Body.port
    }
    $userData = $null
    if ($null -ne $Body.userData -and $Body.userData -ne '') {
        if (-not (Test-KilnInstanceText $Body.userData $script:KilnInstanceMaxUserData)) {
            return New-KilnComputeResponse '400 Bad Request' @{ error = 'Keep the startup script within 16 KiB of text.' }
        }
        $userData = [string]$Body.userData
    }
    if ($null -ne $Body.deviceId -and -not ($Body.deviceId -is [string] -and $Body.deviceId -cmatch '^dev-[0-9a-f]{16}$')) {
        return New-KilnComputeResponse '400 Bad Request' @{ error = 'Choose a listed device or let Kiln place the instance.' }
    }

    $poolInstances = @($script:KilnCompute.Instances | Where-Object { ([string]$_.projectId) -ceq $ProjectId })
    if (@($poolInstances | Where-Object { $_.status -cne 'terminated' }).Count -ge $script:KilnInstanceMaxPerPool) {
        return New-KilnComputeResponse '409 Conflict' @{ error = 'This pool already has 32 instances. Terminate one before launching another.' }
    }
    if (@($poolInstances | Where-Object { $_.status -cne 'terminated' -and $_.name -ceq $Body.name }).Count) {
        return New-KilnComputeResponse '409 Conflict' @{ error = 'An instance with this name already exists in this pool.' }
    }

    # Place on the online Docker host with the most free vCPUs that fits the plan.
    $best = $null
    $bestFree = -1
    $hosts = 0
    foreach ($device in $script:KilnCompute.Devices) {
        if (([string]$device.projectId) -cne $ProjectId) { continue }
        if ($Body.deviceId -and $device.id -cne $Body.deviceId) { continue }
        if (-not $device.PSObject.Properties['instanceHost'] -or $null -eq $device.instanceHost) { continue }
        if (-not (Get-KilnComputeOnline $device $Now)) { continue }
        $hosts++
        $usage = Get-KilnInstanceUsage $device
        $freeVcpus = [int]$device.instanceHost.maxVcpus - $usage.vcpus
        $freeMemory = [int]$device.instanceHost.maxMemoryMiB - $usage.memoryMiB
        if ($freeVcpus -ge $plan.vcpus -and $freeMemory -ge $plan.memoryMiB -and $freeVcpus -gt $bestFree) {
            $best = $device
            $bestFree = $freeVcpus
        }
    }
    if (-not $best) {
        $message = if ($hosts) { 'No connected device has enough free vCPUs and memory for this plan. Choose a smaller plan or add a device.' }
        elseif ($Body.deviceId) { 'The selected device is offline or does not host instances.' }
        else { 'No online device hosts instances. Start a desktop agent with --host-instances and Docker running.' }
        return New-KilnComputeResponse '409 Conflict' @{ error = $message }
    }

    Set-KilnComputeChanged
    $finished = @($script:KilnCompute.Instances | Where-Object { $_.status -ceq 'terminated' })
    $excess = $script:KilnCompute.Instances.Count + 1 - $script:KilnInstanceMaxStored
    if ($excess -gt 0) {
        foreach ($old in @($finished | Sort-Object -Property terminatedAt | Select-Object -First $excess)) { [void]$script:KilnCompute.Instances.Remove($old) }
    }
    $instance = [pscustomobject]@{
        id = New-KilnComputeId 'i'
        projectId = $project
        name = $Body.name
        image = $image.id
        plan = $plan.id
        vcpus = $plan.vcpus
        memoryMiB = $plan.memoryMiB
        port = $port
        userData = $userData
        deviceId = $best.id
        deviceName = $best.name
        desired = 'running'
        status = 'pending'
        rebootCount = 0
        error = $null
        cpuPercent = $null
        memoryUsedMiB = $null
        createdAt = $Now.ToString('o')
        launchedAt = $null
        terminatedAt = $null
        lastReportAt = $null
    }
    $script:KilnCompute.Instances.Add($instance)
    if ($userData) { [void](Add-KilnInstanceCommandRecord $instance 'user-data' $userData $Now) }
    return New-KilnComputeResponse '201 Created' @{ instance = Get-KilnPublicInstance $instance $Now }
}

function Set-KilnInstanceTerminated {
    param($Instance, [DateTimeOffset]$Now, [string]$Message)

    $Instance.desired = 'terminated'
    $Instance.status = 'terminated'
    $Instance.terminatedAt = $Now.ToString('o')
    $Instance.cpuPercent = $null
    $Instance.memoryUsedMiB = $null
    if ($Message) { $Instance.error = $Message }
    foreach ($command in $script:KilnCompute.Commands) {
        if ($command.instanceId -ceq $Instance.id -and $command.status -cin @('queued', 'sent')) {
            $command.status = 'failed'
            $command.error = 'The instance was terminated.'
            $command.finishedAt = $Now.ToString('o')
        }
    }
}

function Set-KilnInstanceAction {
    param($Body, [DateTimeOffset]$Now, [string]$ProjectId)

    if (-not (Test-KilnInstanceId $Body.instanceId) -or $Body.action -cnotin @('start', 'stop', 'reboot', 'terminate')) {
        return New-KilnComputeResponse '400 Bad Request' @{ error = 'Choose an instance and the start, stop, reboot, or terminate action.' }
    }
    $instance = Get-KilnInstance $Body.instanceId $ProjectId
    if (-not $instance) {
        return New-KilnComputeResponse '404 Not Found' @{ error = 'This instance was not found.' }
    }
    if ($instance.status -ceq 'terminated') {
        return New-KilnComputeResponse '409 Conflict' @{ error = 'This instance is already terminated.' }
    }
    Set-KilnComputeChanged
    switch -CaseSensitive ($Body.action) {
        'start' {
            if ($instance.desired -ceq 'terminated') { return New-KilnComputeResponse '409 Conflict' @{ error = 'This instance is shutting down.' } }
            $instance.desired = 'running'
            if ($instance.status -cne 'running') { $instance.status = 'pending' }
            $instance.error = $null
        }
        'stop' {
            if ($instance.desired -ceq 'terminated') { return New-KilnComputeResponse '409 Conflict' @{ error = 'This instance is shutting down.' } }
            $instance.desired = 'stopped'
            if ($instance.status -cne 'stopped') { $instance.status = 'stopping' }
        }
        'reboot' {
            if ($instance.status -cne 'running') { return New-KilnComputeResponse '409 Conflict' @{ error = 'Only a running instance can be rebooted.' } }
            $instance.rebootCount = [int]$instance.rebootCount + 1
        }
        'terminate' {
            $device = $script:KilnCompute.Devices | Where-Object { $_.id -ceq $instance.deviceId } | Select-Object -First 1
            if (-not $device) {
                Set-KilnInstanceTerminated $instance $Now $null
            }
            else {
                $instance.desired = 'terminated'
                $instance.status = 'shutting-down'
            }
        }
    }
    return New-KilnComputeResponse '200 OK' @{ instance = Get-KilnPublicInstance $instance $Now }
}

function Add-KilnInstanceCommand {
    param($Body, [DateTimeOffset]$Now, [string]$ProjectId)

    if (-not (Test-KilnInstanceId $Body.instanceId) -or $Body.type -cnotin @('exec', 'logs')) {
        return New-KilnComputeResponse '400 Bad Request' @{ error = 'Choose an instance and a command or logs request.' }
    }
    $text = $null
    if ($Body.type -ceq 'exec') {
        if (-not (Test-KilnInstanceText $Body.command $script:KilnInstanceMaxCommand) -or -not $Body.command.Trim()) {
            return New-KilnComputeResponse '400 Bad Request' @{ error = 'Enter a command of up to 2,000 characters.' }
        }
        $text = [string]$Body.command
    }
    $instance = Get-KilnInstance $Body.instanceId $ProjectId
    if (-not $instance) {
        return New-KilnComputeResponse '404 Not Found' @{ error = 'This instance was not found.' }
    }
    if ((Get-KilnInstanceDisplayStatus $instance $Now) -cne 'running') {
        return New-KilnComputeResponse '409 Conflict' @{ error = 'Commands run only on a running, reachable instance.' }
    }
    $pending = @($script:KilnCompute.Commands | Where-Object { $_.instanceId -ceq $instance.id -and $_.status -cin @('queued', 'sent') }).Count
    if ($pending -ge $script:KilnInstanceMaxPendingCommands) {
        return New-KilnComputeResponse '429 Too Many Requests' @{ error = 'Wait for earlier commands on this instance to finish.' }
    }
    $command = Add-KilnInstanceCommandRecord $instance ([string]$Body.type) $text $Now
    if (-not $command) {
        return New-KilnComputeResponse '429 Too Many Requests' @{ error = 'Too many commands are waiting. Try again shortly.' }
    }
    return New-KilnComputeResponse '202 Accepted' @{ command = Get-KilnPublicCommand $command }
}

function Get-KilnInstanceCommandResult {
    param($Body, [string]$ProjectId)

    if (-not (Test-KilnInstanceId $Body.commandId 'cmd')) {
        return New-KilnComputeResponse '400 Bad Request' @{ error = 'Provide the command identifier.' }
    }
    $command = $script:KilnCompute.Commands | Where-Object {
        $_.id -ceq $Body.commandId -and ([string]$_.projectId) -ceq $ProjectId
    } | Select-Object -First 1
    if (-not $command) {
        return New-KilnComputeResponse '404 Not Found' @{ error = 'This command was not found. Results are kept until the server restarts.' }
    }
    return New-KilnComputeResponse '200 OK' @{ command = Get-KilnPublicCommand $command }
}

function Clear-KilnInstanceCommands {
    param([DateTimeOffset]$Now)

    foreach ($command in $script:KilnCompute.Commands) {
        if ($command.status -cne 'sent') { continue }
        $limit = if ($command.type -ceq 'user-data') { $script:KilnInstanceUserDataSeconds } else { $script:KilnInstanceCommandSeconds }
        if ([DateTimeOffset]::Parse($command.sentAt).AddSeconds($limit + 30) -le $Now) {
            $command.status = 'timed-out'
            $command.error = 'The device did not return a result in time.'
            $command.finishedAt = $Now.ToString('o')
        }
    }
}

# Reads the device's optional hosting report from a pair or claim body. Returns $false when it is malformed.
function Set-KilnInstanceHost {
    param($Device, $HostInfo)

    if ($null -eq $HostInfo) { return $true }
    if ($HostInfo -isnot [pscustomobject] -or $HostInfo.docker -isnot [bool]) { return $false }
    if (-not $HostInfo.docker) {
        if ($Device.PSObject.Properties['instanceHost'] -and $null -ne $Device.instanceHost) {
            Set-KilnComputeChanged
            $Device.instanceHost = $null
        }
        return $true
    }
    if (-not (Test-KilnComputeNumber $HostInfo.maxVcpus 1 256 -Whole) -or
        -not (Test-KilnComputeNumber $HostInfo.maxMemoryMiB 256 4194304 -Whole) -or
        ($null -ne $HostInfo.runtime -and -not (Test-KilnComputeLabel $HostInfo.runtime 1 60))) {
        return $false
    }
    $next = [pscustomobject]@{
        maxVcpus = [int]$HostInfo.maxVcpus
        maxMemoryMiB = [int]$HostInfo.maxMemoryMiB
        runtime = if ($HostInfo.runtime) { ([string]$HostInfo.runtime).Trim() } else { 'Docker' }
    }
    $current = if ($Device.PSObject.Properties['instanceHost']) { $Device.instanceHost } else { $null }
    if ($null -eq $current -or $current.maxVcpus -ne $next.maxVcpus -or $current.maxMemoryMiB -ne $next.maxMemoryMiB -or $current.runtime -cne $next.runtime) {
        Set-KilnComputeChanged
        Add-Member -InputObject $Device -NotePropertyName instanceHost -NotePropertyValue $next -Force
    }
    return $true
}

# Desired instances and waiting commands for one device, sent with every claim reply.
function Get-KilnInstanceAssignments {
    param($Device, [DateTimeOffset]$Now)

    $instances = [System.Collections.Generic.List[object]]::new()
    $running = @{}
    foreach ($instance in $script:KilnCompute.Instances) {
        if ($instance.deviceId -cne $Device.id -or $instance.status -ceq 'terminated') { continue }
        $image = Get-KilnInstanceImage $instance.image
        $instances.Add(@{
            id = $instance.id
            name = $instance.name
            image = $instance.image
            command = $image.command
            vcpus = $instance.vcpus
            memoryMiB = $instance.memoryMiB
            port = $instance.port
            desired = $instance.desired
            rebootCount = [int]$instance.rebootCount
            network = 'kiln-' + $(if ($instance.projectId) { $instance.projectId } else { 'workshop' })
        })
        if ($instance.status -ceq 'running' -and $instance.desired -ceq 'running') { $running[$instance.id] = $true }
    }
    $commands = [System.Collections.Generic.List[object]]::new()
    foreach ($command in $script:KilnCompute.Commands) {
        if ($command.deviceId -cne $Device.id -or $command.status -cne 'queued' -or -not $running.ContainsKey($command.instanceId)) { continue }
        $command.status = 'sent'
        $command.sentAt = $Now.ToString('o')
        $timeout = if ($command.type -ceq 'user-data') { $script:KilnInstanceUserDataSeconds } else { $script:KilnInstanceCommandSeconds }
        $commands.Add(@{ id = $command.id; instanceId = $command.instanceId; type = $command.type; command = $command.command; timeoutSeconds = $timeout })
    }
    return @{ instances = $instances.ToArray(); commands = $commands.ToArray() }
}

function Set-KilnInstanceReport {
    param($Device, $Body, [DateTimeOffset]$Now)

    if ($Body.instances -isnot [array] -or $Body.instances.Count -gt 64) {
        return New-KilnComputeResponse '400 Bad Request' @{ error = 'Report up to 64 instances.' }
    }
    $Device.connected = $true
    $Device.lastSeenAt = $Now.ToString('o')
    foreach ($report in $Body.instances) {
        if ($report -isnot [pscustomobject] -or -not (Test-KilnInstanceId $report.id) -or
            $report.state -cnotin @('running', 'stopped', 'starting', 'missing', 'failed') -or
            ($null -ne $report.error -and -not (Test-KilnInstanceText $report.error 400)) -or
            ($null -ne $report.cpuPercent -and -not (Test-KilnComputeNumber $report.cpuPercent 0 25600)) -or
            ($null -ne $report.memoryUsedMiB -and -not (Test-KilnComputeNumber $report.memoryUsedMiB 0 4194304))) {
            return New-KilnComputeResponse '400 Bad Request' @{ error = 'Each report needs an instance identifier and a known state.' }
        }
    }
    foreach ($report in $Body.instances) {
        $instance = $script:KilnCompute.Instances | Where-Object { $_.id -ceq $report.id -and $_.deviceId -ceq $Device.id } | Select-Object -First 1
        if (-not $instance -or $instance.status -ceq 'terminated') { continue }
        $before = "$($instance.status)|$($instance.error)"
        $state = [string]$report.state
        switch -CaseSensitive ($instance.desired) {
            'terminated' {
                if ($state -ceq 'missing') { Set-KilnInstanceTerminated $instance $Now $null }
                else { $instance.status = 'shutting-down' }
            }
            'stopped' {
                $instance.status = if ($state -cin @('stopped', 'missing')) { 'stopped' } elseif ($state -ceq 'failed') { 'failed' } else { 'stopping' }
            }
            default {
                if ($state -ceq 'running') {
                    $instance.status = 'running'
                    $instance.error = $null
                    if (-not $instance.launchedAt) { $instance.launchedAt = $Now.ToString('o') }
                }
                elseif ($state -ceq 'failed') {
                    $instance.status = 'failed'
                    $instance.error = if ($report.error) { [string]$report.error } else { 'The device could not start this instance.' }
                }
                else { $instance.status = 'pending' }
            }
        }
        if ($instance.status -ceq 'running') {
            $instance.cpuPercent = if ($null -ne $report.cpuPercent) { [Math]::Round([double]$report.cpuPercent, 1) } else { $null }
            $instance.memoryUsedMiB = if ($null -ne $report.memoryUsedMiB) { [Math]::Round([double]$report.memoryUsedMiB, 1) } else { $null }
        }
        elseif ($instance.status -cne 'terminated') {
            $instance.cpuPercent = $null
            $instance.memoryUsedMiB = $null
        }
        $instance.lastReportAt = $Now.ToString('o')
        if ("$($instance.status)|$($instance.error)" -cne $before) { Set-KilnComputeChanged }
    }
    return New-KilnComputeResponse '200 OK' @{ accepted = $Body.instances.Count }
}

function Set-KilnInstanceCommandResult {
    param($Device, $Body, [DateTimeOffset]$Now)

    if (-not (Test-KilnInstanceId $Body.commandId 'cmd') -or
        ($null -ne $Body.exitCode -and -not (Test-KilnComputeNumber $Body.exitCode -2147483648 2147483647 -Whole)) -or
        ($null -ne $Body.output -and -not (Test-KilnInstanceText $Body.output $script:KilnInstanceMaxOutput)) -or
        ($null -ne $Body.error -and -not (Test-KilnInstanceText $Body.error 400)) -or
        ($null -ne $Body.truncated -and $Body.truncated -isnot [bool])) {
        return New-KilnComputeResponse '400 Bad Request' @{ error = 'Provide the command identifier, exit code, and output up to 64 KiB.' }
    }
    $command = $script:KilnCompute.Commands | Where-Object { $_.id -ceq $Body.commandId -and $_.deviceId -ceq $Device.id } | Select-Object -First 1
    if (-not $command) {
        return New-KilnComputeResponse '404 Not Found' @{ error = 'This command was not found.' }
    }
    if ($command.status -cne 'sent') {
        return New-KilnComputeResponse '200 OK' @{ command = Get-KilnPublicCommand $command }
    }
    $command.exitCode = if ($null -ne $Body.exitCode) { [int]$Body.exitCode } else { $null }
    $command.output = if ($null -ne $Body.output) { [string]$Body.output } else { '' }
    $command.truncated = [bool]$Body.truncated
    $command.error = if ($Body.error) { [string]$Body.error } else { $null }
    $command.status = if ($command.error -or ($null -ne $command.exitCode -and $command.exitCode -ne 0)) { 'failed' } else { 'completed' }
    $command.finishedAt = $Now.ToString('o')
    $Device.connected = $true
    $Device.lastSeenAt = $Now.ToString('o')
    return New-KilnComputeResponse '200 OK' @{ command = Get-KilnPublicCommand $command }
}

function Get-KilnRelayAuthorization {
    param($Body)

    $secret = $script:KilnRelaySecret
    $supplied = if ($Body.secret -is [string]) { $Body.secret } else { '' }
    # Compare digests so the check takes the same time however much of the secret matches.
    if (-not $secret -or (Get-KilnComputeDigest $supplied) -cne (Get-KilnComputeDigest $secret)) {
        return New-KilnComputeResponse '403 Forbidden' @{ error = 'Only the Kiln relay can use this route.' }
    }
    $device = if ($Body.token -is [string]) { Get-KilnComputeWorker $Body.token }
    if (-not $device) {
        return New-KilnComputeResponse '401 Unauthorized' @{ error = 'This device token is not valid.' }
    }
    $ids = @($script:KilnCompute.Instances | Where-Object { $_.deviceId -ceq $device.id -and $_.status -cne 'terminated' } | ForEach-Object { $_.id })
    return New-KilnComputeResponse '200 OK' @{ deviceId = $device.id; instanceIds = $ids }
}

function Test-KilnSavedInstance {
    param($Instance)

    return (Test-KilnInstanceId $Instance.id) -and $Instance.status -cin $script:KilnInstanceStatuses -and
        $Instance.desired -cin @('running', 'stopped', 'terminated') -and (Get-KilnInstanceImage $Instance.image) -and
        (Get-KilnInstancePlan $Instance.plan) -and $Instance.deviceId -is [string] -and
        ($null -eq $Instance.projectId -or (Test-KilnComputeProjectId $Instance.projectId))
}
